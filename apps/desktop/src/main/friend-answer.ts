import { addressedBot, ANSWER_CHARS, RATE_MINUTE, appendExchange, endInbox, keptTurn, envelopeId, keepInbox, outcomeOf, readInbox, OUTBOX_MS, type InboxEntry, askOwnerTool, changeFriends, engineCwd, fileGuard, friendPersona, gatedItem, guard, listTasks, loadBots, localDay, outside, runBot, sharedFor, type Bot, type BotTurn, type DelegatedTask, type Engine, type Exchange, type Friend, type FriendFile, type Guarded, type HeardMark, type HeardState, type Outcome, type Refusal, type Serve, type VaultPaths } from 'core'
import { attachmentError } from '../shared/attachments.js'
import { withModelCallContext } from './model-call-metrics.js'

export const ANSWER_MS = 30_000, ANSWER_CALLS = 4, OWNER_MS = 600_000
export type OwnerSaid = 'approve' | 'always' | 'cancel' | 'later'

export interface AnswerPorts {
  engine(): Promise<{ engine: Engine; guided: boolean } | undefined>
  tasks?(): Promise<readonly DelegatedTask[]>
  owner(bot: string, friend: Friend, card: { asked: string; says: string; item?: string }, signal: AbortSignal): Promise<OwnerSaid>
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
  keepHeard(room: string, key: string, heard: HeardMark): Promise<void>
  inLane<T>(id: string, work: () => Promise<T>): Promise<T>
  told: Tell
}

export interface Tell { waiting(entry: InboxEntry): void; done(entry: InboxEntry): void }
export interface Asked { from: string; id: string; at: number; question: string; files: FriendFile[]; bot?: string }

export const sized = (files: readonly FriendFile[]) => files.map(one => ({ name: one.name, size: one.bytes.length }))

export function friendAnswer(deps: AnswerDeps): { serve: Serve; take(asked: Asked, tell?: Tell): Promise<void>; resume(): Promise<void>; halt(id: string, reason: Refusal): Promise<void>; stopAll(): Promise<void> } {
  const { now, inLane } = deps
  const lastMinute = new Map<string, number[]>()
  const steps = new Map<string, Set<{ stop(reason: Refusal): void }>>()

  const admit = (id: string, question: string, files: readonly FriendFile[], bots: readonly Bot[], addressed: string | undefined, asked: number) => changeFriends(deps.paths, (friends): { later: true } | { refused: Guarded | 'file_refused'; friend?: Friend } | { friend: Friend; bot: Bot } => {
    const at = now(), friend = friends.find(one => one.id === id)
    const recent = (lastMinute.get(id) ?? []).filter(time => time > at.getTime() - 60_000)
    const bot = friend && addressedBot(friend, bots, addressed)
    const refused = guard(friend, question, at, recent) ?? (bot ? undefined : 'hidden') ?? (friend && fileGuard(friend, sized(files), at, attachmentError)) ?? (asked + OUTBOX_MS < at.getTime() ? 'rate' : undefined)
    if (refused === 'rate' && recent.length >= RATE_MINUTE && asked < at.getTime() - 60_000 && !guard(friend, question, at, [])) return { later: true }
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

  async function answerFriend(entry: InboxEntry, waiting: () => void, seen: Pick<Exchange, 'used' | 'gated'>): Promise<Outcome> {
    const { from: id, bot: addressed = '', question, files = [] } = entry, said = `heard:${id}:${entry.id}`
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
    const room = bot.id, kept = (await keptTurn(deps.paths, room, said))?.heard
    if (kept && kept.state !== 'answering' && kept.state !== 'waiting') {
      steps.get(id)?.delete(step)
      return kept.state === 'answered' ? { answer: kept.answer ?? '' } : { refused: (kept.reason ?? 'no_answer') as Refusal }
    }
    const line = (state: HeardState, more: Pick<HeardMark, 'answer' | 'reason'> = {}) => deps.keepHeard(room, said, { from: friend.name, question, state, ...files.length ? { files: [...files] } : {}, ...more })
    await line('answering')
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
      await line('waiting')
      const owner = new AbortController(), wait = setTimeout(() => owner.abort(), OWNER_MS)
      abort.signal.addEventListener('abort', () => owner.abort(), { once: true })
      const said = await deps.answer.owner(room, friend, { asked: question, says: words, ...item ? { item: item.title } : {} }, owner.signal).catch((): OwnerSaid => 'cancel').finally(() => clearTimeout(wait))
      const yes = said === 'approve' || said === 'always'
      if (yes) { const still = await unchanged(); if (!still) return denied(still) }
      if (item) seen.gated = { title: item.title, agreed: yes }
      if (said === 'always' && item) await deps.standing?.keep(friend.id, item.id)
      if (yes) { tick(); await line('answering'); return agreed(item?.text) }
      end(said === 'later' || owner.signal.aborted ? 'no_answer' : 'declined')
      return { agreed: false }
    }
    const run = withModelCallContext({ channel: said, task: said, purpose: 'task' }, async (): Promise<Outcome> => {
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
      clearTimeout(clock)
      const result = await runBot({ engine: ready.engine, workdir: engineCwd(deps.paths), tools: [askOwnerTool({ ask })] }, outside([question, ...read].join('\n\n'), friend.name), { role: 'answer', persona: friendPersona({ name: bot.name, role: bot.purpose }, !!context), guided: ready.guided, maxCalls: ANSWER_CALLS, signal: abort.signal, onStart: tick, ...context ? { context: { team: context } } : {} })
      const answer = result.answer.trim()
      return ended || !answer ? { refused: ended ?? 'no_answer' } : { answer }
    }).catch((): Outcome => ({ refused: ended ?? 'no_answer' })).finally(() => clearTimeout(clock))
    const outcome = await run
    steps.get(id)?.delete(step)
    if (deps.closed()) return outcome
    if ('answer' in outcome) await line('answered', { answer: outcome.answer })
    else await line(outcome.refused === 'declined' ? 'declined' : 'unanswered', { reason: outcome.refused })
    return outcome
  }

  const serving = new Map<string, Set<Promise<unknown>>>()
  const keepFiles = async (files: readonly FriendFile[]): Promise<string[] | undefined> => {
    if (files.length && !deps.files) return undefined
    const kept: string[] = []
    for (const file of files) { const id = await deps.files!.save(file.name, file.bytes).catch(() => undefined); if (!id) return undefined; kept.push(id) }
    return kept
  }
  const log = async (entry: InboxEntry, files: readonly { name: string; size: number }[], seen: Pick<Exchange, 'used' | 'gated'> = {}) => {
    const friend = (await deps.friends()).find(one => one.id === entry.from)
    if (friend) await appendExchange(deps.paths, { at: now().toISOString(), friend: friend.id, name: friend.name, direction: 'answered', question: entry.question, ...entry.answer !== undefined ? { answer: entry.answer } : {}, ...files.length ? { files: [...files] } : {}, state: entry.state === 'answered' ? 'answered' : entry.reason ?? 'no_answer', key: `answered:${entry.from}:${entry.id}`, ...seen })
  }
  const keep = <T>(set: Set<Promise<T>>, work: Promise<T>): Promise<T> => { set.add(work); void work.finally(() => set.delete(work)).catch(() => undefined); return work }
  const track = <T>(id: string, work: Promise<T>): Promise<T> => {
    serving.set(id, new Set([...serving.get(id) ?? [], work]))
    void work.finally(() => serving.get(id)?.delete(work)).catch(() => undefined)
    return work
  }
  const run = (entry: InboxEntry, tell: Tell, files: readonly { name: string; size: number }[], seen: Pick<Exchange, 'used' | 'gated'> = {}) => track(entry.from, inLane(entry.from, () => answerFriend(entry, () => tell.waiting(entry), seen))
    .then(async answered => {
      if (deps.closed()) return
      const outcome = 'answer' in answered && answered.answer.length > ANSWER_CHARS ? { refused: 'too_long' as const } : answered
      await log({ ...entry, ...'answer' in outcome ? { state: 'answered', answer: outcome.answer } : { state: 'refused', reason: outcome.refused } }, files, seen)
      const ended = await endInbox(deps.paths, entry.from, entry.id, outcome)
      if (ended) tell.done(ended)
    }))

  const taking = new Set<Promise<void>>()
  const take = (asked: Asked, tell: Tell = deps.told): Promise<void> => track(asked.from, keep(taking, inLane(`in:${asked.from}`, async () => {
    const known = (await readInbox(deps.paths)).find(one => one.from === asked.from && one.id === asked.id)
    if (known) { if (known.state !== 'received') tell.done(known); return }
    const at = now().getTime(), base = { from: asked.from, id: asked.id, at: asked.at, question: asked.question, ...asked.bot ? { bot: asked.bot } : {} }
    const admitted = await admit(asked.from, asked.question, asked.files, await loadBots(deps.paths), asked.bot, asked.at)
    if ('later' in admitted) throw new Error('later')
    const kept = 'refused' in admitted ? undefined : await keepFiles(asked.files)
    const refused = 'refused' in admitted ? admitted.refused : kept ? undefined : 'file_refused'
    const entry = await keepInbox(deps.paths, refused ? { ...base, state: 'refused', reason: refused } : { ...base, state: 'received', bot: (admitted as { bot: Bot }).bot.id, ...kept!.length ? { files: kept } : {} }, at)
    if (entry.state === 'received') { void run(entry, tell, sized(asked.files)); return }
    await log(entry, sized(asked.files))
    tell.done(entry)
  })))

  const serve: Serve = (from, question, waiting, files, bot) => new Promise(resolve => {
    void take({ from, id: envelopeId(), at: now().getTime(), question, files, ...bot ? { bot } : {} }, { waiting, done: entry => resolve(outcomeOf(entry)) }).catch(() => resolve({ refused: 'no_answer' }))
  })

  async function resume(): Promise<void> {
    for (const entry of (await readInbox(deps.paths)).filter(one => one.state === 'received').sort((a, b) => a.at - b.at)) void run(entry, deps.told, [])
  }

  async function halt(id: string, reason: Refusal): Promise<void> {
    for (const step of steps.get(id) ?? []) step.stop(reason)
    await Promise.all([...serving.get(id) ?? []].map(one => one.catch(() => undefined)))
    await new Promise(done => setImmediate(done))
  }

  async function stopAll(): Promise<void> {
    for (const step of [...steps.values()].flatMap(one => [...one])) step.stop('no_answer')
    await Promise.all([...taking].map(one => one.catch(() => undefined)))
  }

  return { serve, take, resume, halt, stopAll }
}
