import { addressedBot, appendExchange, askOwnerTool, changeFriends, engineCwd, fileGuard, friendPersona, gatedItem, guard, listTasks, loadBots, localDay, outside, runBot, sharedFor, type Bot, type BotTurn, type DelegatedTask, type Engine, type Exchange, type Friend, type FriendFile, type Guarded, type Outcome, type Refusal, type Serve, type VaultPaths } from 'core'
import { attachmentError } from '../shared/attachments.js'
import type { RoomState } from '../shared/rooms.js'

export const ANSWER_MS = 30_000, ANSWER_CALLS = 4, OWNER_MS = 600_000
export type OwnerSaid = 'approve' | 'always' | 'cancel' | 'later'

export interface AnswerPorts {
  engine(): Promise<{ engine: Engine; guided: boolean } | undefined>
  tasks?(): Promise<readonly DelegatedTask[]>
  owner(room: string, friend: Friend, card: { asked: string; says: string; item?: string }, signal: AbortSignal): Promise<OwnerSaid>
  room?(room: string, turn: BotTurn): void
  left?(room: string): void
}

export interface AnswerDeps {
  paths: VaultPaths
  answer: AnswerPorts
  standing?: { covers(friend: string, item?: string): Promise<boolean>; keep(friend: string, item?: string): Promise<void> }
  files?: { save(name: string, bytes: Buffer): Promise<string>; text(id: string, signal: AbortSignal): Promise<string> }
  now(): Date
  closed(): boolean
  friends(): Promise<readonly Friend[]>
  roomOf(friend: Friend): string
  keepTurn(room: string, turn: Omit<BotTurn, 'at'>): Promise<void>
  keepState(room: string, state: RoomState): Promise<void>
  inLane<T>(id: string, work: () => Promise<T>): Promise<T>
}

export const sized = (files: readonly FriendFile[]) => files.map(one => ({ name: one.name, size: one.bytes.length }))

export function friendAnswer(deps: AnswerDeps): { serve: Serve; halt(id: string, reason: Refusal): Promise<void>; stopAll(): void } {
  const { now, keepTurn, keepState, inLane } = deps
  const lastMinute = new Map<string, number[]>()
  const steps = new Map<string, Set<{ stop(reason: Refusal): void }>>()

  const admit = (id: string, question: string, files: readonly FriendFile[], bots: readonly Bot[], addressed?: string) => changeFriends(deps.paths, (friends): { refused: Guarded | 'file_refused'; friend?: Friend } | { friend: Friend; bot: Bot } => {
    const at = now(), friend = friends.find(one => one.id === id)
    const recent = (lastMinute.get(id) ?? []).filter(time => time > at.getTime() - 60_000)
    const bot = friend && addressedBot(friend, bots, addressed)
    const refused = guard(friend, question, at, recent) ?? (bot ? undefined : 'hidden') ?? (friend && fileGuard(friend, sized(files), at, attachmentError))
    if (refused || !friend || !bot) return { refused: refused || 'removed', ...friend ? { friend } : {} }
    const day = localDay(at), same = friend.day?.date === day
    friend.day = { date: day, asked: (same ? friend.day!.asked : 0) + 1, bytes: (same ? friend.day!.bytes ?? 0 : 0) + sized(files).reduce((sum, one) => sum + one.size, 0) }
    lastMinute.set(id, [...recent, at.getTime()])
    return { friend: { ...friend }, bot }
  })

  const access = async (id: string, addressed: string): Promise<{ refused: Refusal } | { friend: Friend; bot: Bot }> => {
    const closed = deps.closed()
    const friend = closed ? undefined : (await deps.friends()).find(one => one.id === id)
    const bot = friend?.status === 'active' ? addressedBot(friend, await loadBots(deps.paths), addressed) : undefined
    const refused: Refusal | undefined = closed ? 'no_answer' : friend?.status === 'blocked' ? 'blocked' : friend?.status !== 'active' ? 'removed' : bot ? undefined : 'hidden'
    return refused || !friend || !bot ? { refused: refused ?? 'removed' } : { friend, bot }
  }

  async function answerFriend(id: string, addressed: string, question: string, waiting: () => void, files: readonly string[], seen: Pick<Exchange, 'used' | 'gated'>): Promise<Outcome> {
    const abort = new AbortController()
    let ended: Refusal | undefined, clock: NodeJS.Timeout | undefined
    const end = (reason: Refusal) => { ended ??= reason; abort.abort() }
    const step = { stop: end }
    steps.set(id, new Set([...steps.get(id) ?? [], step]))
    const opened = await access(id, addressed)
    if ('refused' in opened || ended) {
      steps.get(id)?.delete(step)
      return { refused: ended ?? ('refused' in opened ? opened.refused : 'removed') }
    }
    const { friend } = opened
    let bot = opened.bot
    const room = deps.roomOf(friend)
    await keepTurn(room, { role: 'assistant', text: question, by: { id: room, name: friend.name }, ...files.length ? { attachments: [...files] } : {} })
    const tick = () => { clearTimeout(clock); clock = setTimeout(() => end('no_answer'), ANSWER_MS) }
    let askFirst: string[] = []
    const ask = async (words: string, title?: string): Promise<{ agreed: boolean; text?: string } | { refused: string; askFirst: string[] }> => {
      const item = title === undefined ? undefined : await gatedItem(deps.paths, friend.id, title)
      if (title !== undefined && !item) return { refused: 'No ask-first item has that title.', askFirst }
      const agreed = (text?: string) => { if (item) seen.gated = { title: item.title, agreed: true }; return { agreed: true, ...text === undefined ? {} : { text } } }
      const unchanged = async (): Promise<boolean | undefined> => {
        const live = await access(id, addressed)
        if ('refused' in live) { end(live.refused); return undefined }
        return !item || (await gatedItem(deps.paths, friend.id, item.title))?.id === item.id
      }
      const denied = (still: boolean | undefined) => {
        if (item) seen.gated = { title: item.title, agreed: false }
        if (still === undefined) return { agreed: false }
        tick()
        return { refused: 'That ask-first item changed while the owner was asked.', askFirst }
      }
      if (item && await deps.standing?.covers(friend.id, item.id)) { const still = await unchanged(); return still ? agreed(item.text) : denied(still) }
      clearTimeout(clock)
      waiting()
      const owner = new AbortController(), wait = setTimeout(() => owner.abort(), OWNER_MS)
      abort.signal.addEventListener('abort', () => owner.abort(), { once: true })
      const said = await deps.answer.owner(room, friend, { asked: question, says: words, ...item ? { item: item.title } : {} }, owner.signal).catch((): OwnerSaid => 'cancel').finally(() => clearTimeout(wait))
      const yes = said === 'approve' || said === 'always'
      if (yes) { const still = await unchanged(); if (!still) return denied(still) }
      if (item) seen.gated = { title: item.title, agreed: yes }
      if (said === 'always' && item) await deps.standing?.keep(friend.id, item.id)
      if (yes) { tick(); return agreed(item?.text) }
      end(said === 'later' || owner.signal.aborted ? 'no_answer' : 'declined')
      return { agreed: false }
    }
    const run = (async (): Promise<Outcome> => {
      const ready = await deps.answer.engine()
      if (!ready) return { refused: 'no_answer' }
      const fresh = await access(id, addressed)
      if ('refused' in fresh) return fresh
      bot = fresh.bot
      const shared = await sharedFor(deps.paths, fresh.friend, await (deps.answer.tasks?.() ?? listTasks(deps.paths)), now())
      seen.used = shared.used
      askFirst = shared.gated.map(one => one.title)
      const context = [shared.open, shared.gated.length ? `Ask first: ${shared.gated.map(one => JSON.stringify(one.title)).join(', ')}` : ''].filter(Boolean).join('\n\n')
      tick()
      const read = await Promise.all(files.map(file => deps.files!.text(file, abort.signal)))
      const result = await runBot({ engine: ready.engine, workdir: engineCwd(deps.paths), tools: [askOwnerTool({ ask })] }, outside([question, ...read].join('\n\n'), friend.name), { role: 'answer', persona: friendPersona({ name: bot.name, role: bot.purpose }, !!context), guided: ready.guided, maxCalls: ANSWER_CALLS, signal: abort.signal, ...context ? { context: { team: context } } : {} })
      const answer = result.answer.trim()
      return ended || !answer ? { refused: ended ?? 'no_answer' } : { answer }
    })().catch((): Outcome => ({ refused: ended ?? 'no_answer' })).finally(() => clearTimeout(clock))
    const outcome = await run
    steps.get(id)?.delete(step)
    if ('answer' in outcome) await keepTurn(room, { role: 'assistant', text: outcome.answer, by: { id: bot.id, name: bot.name } })
    else if (outcome.refused !== 'blocked' && outcome.refused !== 'removed') await keepState(room, outcome.refused)
    return outcome
  }

  const serving = new Map<string, Set<Promise<Outcome>>>()
  const keepFiles = async (files: readonly FriendFile[]): Promise<string[] | undefined> => {
    if (files.length && !deps.files) return undefined
    const kept: string[] = []
    for (const file of files) { const id = await deps.files!.save(file.name, file.bytes).catch(() => undefined); if (!id) return undefined; kept.push(id) }
    return kept
  }
  const serveOne = async (id: string, question: string, waiting: () => void, files: FriendFile[], bot?: string): Promise<Outcome> => {
    const admitted = await admit(id, question, files, await loadBots(deps.paths), bot)
    const kept = 'refused' in admitted ? undefined : await keepFiles(files)
    const seen: Pick<Exchange, 'used' | 'gated'> = {}
    const outcome: Outcome = 'refused' in admitted ? { refused: admitted.refused } : !kept ? { refused: 'file_refused' } : await inLane(id, () => answerFriend(id, admitted.bot.id, question, waiting, kept, seen))
    const friend = admitted.friend
    if (friend) await appendExchange(deps.paths, { at: now().toISOString(), friend: friend.id, name: friend.name, direction: 'answered', question, ...'answer' in outcome ? { answer: outcome.answer } : {}, ...files.length ? { files: sized(files) } : {}, state: 'answer' in outcome ? 'answered' : outcome.refused, ...seen })
    return outcome
  }
  const serve: Serve = (id, question, waiting, files, bot) => {
    const one = serveOne(id, question, waiting, files, bot)
    serving.set(id, new Set([...serving.get(id) ?? [], one]))
    void one.finally(() => serving.get(id)?.delete(one))
    return one
  }

  async function halt(id: string, reason: Refusal): Promise<void> {
    for (const step of steps.get(id) ?? []) step.stop(reason)
    await Promise.all([...serving.get(id) ?? []].map(one => one.catch(() => undefined)))
    await new Promise(done => setImmediate(done))
  }

  return { serve, halt, stopAll: () => { for (const step of [...steps.values()].flatMap(one => [...one])) step.stop('no_answer') } }
}
