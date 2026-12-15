import { finish, handedPart, listTasks, loadBots, LOOKUP_MAX_CALLS, peerRequest, peerThread, runBot, sendPeer, TEAM_ANSWER_MS, type EnqueueResult, type InboxItem, type PeerSend } from 'core'
import { SPEAK_RULE, whoLine } from 'core/src/prompt'
import { peerWork } from '../src/main/part-tools.js'
import { teamRunner as realTeam, type TurnKit } from '../src/main/team-runner.js'

type Deps = Parameters<typeof realTeam>[0]
type Team = ReturnType<typeof realTeam>

export function teamRunner(deps: Deps): Team {
  const { paths } = deps, scale = (deps.answerMs ?? TEAM_ANSWER_MS) / TEAM_ANSWER_MS
  const kits = new Map<string, TurnKit>(), live = new Map<string, { job: string; part: string; control: AbortController }>()
  let last: TurnKit | undefined
  const stillOpen = async (): Promise<void> => {
    const tasks = await listTasks(paths).catch(() => [])
    for (const [key, one] of live) {
      const task = tasks.find(t => t.id === one.job), m = task?.team?.members.find(member => member.id === one.part)
      if (!m || !['hired', 'working', 'waiting'].includes(m.state) || task?.state === 'stopped') { live.delete(key); one.control.abort() }
    }
  }
  const room = async (send: PeerSend, item: InboxItem): Promise<void> => {
    const job = send.task.id, part = send.part.id, key = `${job}/${part}`, control = new AbortController()
    live.set(key, { job, part, control })
    await team.peerState(job, part, 'working')
    const task = (await listTasks(paths)).find(t => t.id === job), member = task?.team?.members.find(m => m.id === part)
    const kit = kits.get(`bot-${send.task.botId}`) ?? last
    if (!task || !member || !kit) { live.delete(key); return team.peerBack(job, part, { state: 'failed' }) }
    deps.memberStarted?.(job, part)
    const due = Date.now() + (deps.answerMs ?? TEAM_ANSWER_MS)
    const work = peerWork({ from: send.from, part: member, due, hop: peerThread(send.task, part).hop }, [...await kit.toolsFor(`bot-${send.to.id}`), ...await team.asking(`bot-${send.to.id}`)], scale)
    const bot = (await loadBots(paths)).find(one => one.id === send.to.id), role = bot?.label?.trim()
    const persona = { who: whoLine({ name: send.to.name, ...(role ? { role } : {}) }), rule: SPEAK_RULE }
    const step = (prompt: string, tools: typeof work.tools, signal: AbortSignal) => (deps.run ?? runBot)({ engine: kit.engine, workdir: kit.workdir, tools }, prompt, {
      signal, persona, session: send.to.id, guided: kit.guided, role: 'teammate',
      onStart: () => work.begin(), onToken: () => work.begin(), onStep: line => deps.step(`bot-${send.to.id}`, line),
      waitingForPerson: () => deps.waitingForPerson(`bot-${send.to.id}`),
      ...(member.lookup ? { maxCalls: LOOKUP_MAX_CALLS } : {}),
    })
    const first = await step(`${handedPart(member.brief)}\n\n${peerRequest(send.from.name, member)}`, work.tools, AbortSignal.any([control.signal, work.handed])).catch(() => undefined)
    work.end()
    const closing = work.last()
    if (closing && !control.signal.aborted) await step(closing.prompt, closing.tools, AbortSignal.any([control.signal, closing.signal])).catch(() => undefined)
    work.done()
    const back = work.timedOut() ? undefined : work.back(), stopped = control.signal.aborted
    live.delete(key)
    deps.endLane(`bot-${send.to.id}`)
    await finish(paths, send.to.id, item.id, back || first?.answer.trim() ? 'done' : 'failed')
    if (first?.asked && !back && !stopped) return team.peerState(job, part, 'waiting')
    const files = first?.files?.length ? { files: first.files } : {}
    await team.peerBack(job, part, stopped ? { state: 'stopped' } : back ? { state: 'done', handBack: back, ...files } : first ? { state: 'done', answer: first.answer, ...files } : { state: 'failed' })
  }
  const team: Team = realTeam({
    ...deps,
    changed: () => { deps.changed(); void stillOpen() },
    sendPeer: deps.sendPeer ?? (async (send): Promise<EnqueueResult> => {
      const sent = await sendPeer(paths, send)
      if (sent.ok && !sent.existing && !send.note) void room(send, sent.item)
      return sent
    }),
  })
  return new Proxy(team, { get: (target, prop) => prop === 'tools' ? (channel: string, kit: TurnKit, changed: () => void) => { kits.set(channel, kit); last = kit; return target.tools(channel, kit, changed) } : Reflect.get(target, prop, target) as unknown })
}
