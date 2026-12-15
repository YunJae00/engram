import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeJsonFile, PING_MISSES, addBotTask, addConnector, backgroundOpen, markTold, runningFact, toldBy, continuationPrompt, createTask, engineCwd, handedFrom, listTasks, loadBotMemory, loadBots, localDay, LOOKUP_TOOLS, markBotTask, memberPersona, openItems, appendBotTurn, backKey, finish, peerHistory, peerThread, sendPeer, RESULT_STEP_MS, TEAM_ANSWER_MS, mergeMemory, noteRuns, pairedHub, pairedTransport, PERSON_MEMORY, readFriends, readBotTranscript, shownExchanges, readOutbox, isOpen, recordFacts, changeFriends, appendExchange, TEAM_MEMORY, renameBot, identity, allowedAddress, A2A, DEFAULT_RANGES, FRIEND_KEY, invitesIn, HELLO_MS, readLinks, readRuns, readConnectors, restartJob, runBot, scheduledTurn, teamTool, transitionJob, updateTask, type Engine, type FriendDesk, type ShownExchange, type PairedHub, type ToolSessionJob, type ToolSessionResult, type RunLine, type Schedule, type VaultPaths, type PeerSend, type InboxItem } from 'core'
import { answer, callIn, greet, openWorld, peekIn, worldTools, type AnswerTrace, type World } from './answer.js'
import { rememberTurn } from './bot-memory.js'
import type { ClaudeInputs } from './engine-claude.js'
import { SessionPool } from './engine-claude-session.js'
import { lookAsHelper } from './helper-lanes.js'
import type { teamRunner } from './team-runner.js'
import { peerJob, peerWork } from './part-tools.js'
import { stopAsked, stopLineIn } from './locale/stop-words.js'
import { closingLang } from './task-closing.js'
import { backLine } from './locale/back-line.js'
import { standingTick, type RunEnd, type ScheduledRun } from './standing.js'
import { keepTask } from './watch-files.js'
import { scriptedDesk, scriptedOffice, type DeskRecord, type ScriptedApp, type ScriptedOffice } from './scripted-desk.js'
import { serveConnector, type ScriptedTool } from './connector-script.js'
import { connectorAddressRule, connectorClient, memorySecrets, type SecretStore } from './connectors.js'
import { friendDesk, friendStanding, roomOf, type FilePort, type FriendDeskDeps } from './friends.js'
import { approvalsStore } from './approvals.js'
import { isRoom, stateTurn } from '../shared/rooms.js'

const SETTLE_MS = 3_000
const settle = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
export const inputBeforeReport = (replyVisibleAt: number, reportVisibleAt: number, secondWhileOpen: boolean): boolean => secondWhileOpen && replyVisibleAt < reportVisibleAt && reportVisibleAt < Infinity

export interface SiteLog { visits: string[]; posts: string[] }
export interface CaseRun {
  answers: string[]
  site: SiteLog
  tasks: { goal: string; schedule?: { hour?: number; days?: number[] }; watch?: { tool: string } }[]
  runs: RunLine[]
  steps: string[]
  files: string[]
  trace: AnswerTrace
  turns: AnswerTrace[]
  thread: World['history']
  speakers: { name: string; text: string; firstMs?: number; doneMs: number }[]
  choices: string[]
  rooms: Record<string, World['history']>
  members: { id: string; parentId: string | null; name: string; state: string; hiredAt: string; startedAt?: string; runs: string[]; finishedAt?: string; handoffFrom?: string; handoffTo?: string; result?: string; sources?: string[] }[]
  reports: { text: string; members: { name: string; state: string }[]; fact: string; ms: number }[]
  roster: string[]
  links: { from: string; to: string; outcome: string; reason?: string }[]
  inputReady: boolean
  stopMs?: number
  doneMs: number
  bubbles: number
  spokeAfterStop: boolean
  family?: { alive: number; grew: boolean }
  restarted?: { at: string; crashed?: AnswerTrace }
  kept: string[]
  cards: string[]
  apps: Record<string, DeskRecord>
  written: Record<string, string>
  connectors: { name: string; address: string }[]
  served: { tool: string; args: unknown }[]
  friends: FriendRow[]
  far?: { thread: World['history']; friends: FriendRow[]; cards: string[]; calls: number; frames: string[]; room: RoomTurn[]; log: ShownExchange[]; steps: string[][]; tasks: number; roster: string[]; files: string[]; stored: Record<string, string> }
  outbox: { text: string; state: string }[]
  waited?: number
  room: RoomTurn[]
  nearRooms: { name: string; owner: string; tells: boolean }[]
  botRooms: Record<string, RoomTurn[]>
  log: ShownExchange[]
  strangers: { closed: boolean; calls: number; threadSame: boolean; friendsSame: boolean }[]
}
export interface FriendRow { name: string; owner: string; status: string }
export interface RoomTurn { role: 'user' | 'assistant'; text: string; by?: string; state?: string; files?: string[] }
export type FriendEvent = { side: 'near' | 'far'; say(link: string): string } | { swapKey: 'far' } | { stranger: string } | { farRoom: string; calls?: (near: number) => void } | { nearRoom: string; bot: string; calls?: (far: number) => void } | { back: 'far' } | { restart: 'near' }
export interface EvalCase {
  id: string
  ask(url: string, connector: string): string
  as?: 'teammate' | 'helper'
  page?(path: string): { html: string; status?: number } | null
  aside?: { afterMs: number; text: string }
  second?: { afterMs: number; text: string | ((url: string) => string); from?: 'part' | 'token' | 'end' | 'command'; family?: { list: string; withinMs: number } }
  team?: { name: string; role: string }[]
  before?: string[]
  kept?: { text: string; kind?: string; days: number; bot?: boolean }[]
  newRoom?: boolean
  files?: Record<string, string>
  judged?: boolean
  maxRounds?: number
  desk?: [string, string, number][]
  restart?: { afterMs: number; from: 'part' | 'file' }
  tap?: number
  clock?: string
  keptTasks?: KeptTask[]
  ranBefore?: { task: number; daysAgo: number; state: RunLine['state'] }[]
  wake?: Ticks[]
  then?: Ticks[]
  apps?: ScriptedApp[]
  office?: ScriptedOffice
  cards?: 'approve' | 'cancel'
  connector?: { tools: ScriptedTool[]; seeded?: string }
  friend?: { person: string; bot: string; near?: string; cards?: 'approve' | 'cancel'; friends?: boolean; events: FriendEvent[]; room?: true | string; team?: { name: string; role: string }[]; done?: string[]; kept?: string[]; files?: Record<string, string>; asked?: number; log?: { question: string; answer: string }[]; away?: true; standing?: true; attach?: Record<string, string> }
  grade(run: CaseRun): Record<string, boolean>
}
export interface KeptTask { what: string; time?: string; days?: number[]; every?: number; date?: number; keptDaysAgo?: number; ranDaysAgo?: number; old?: true; folder?: string }
export interface Ticks { ticks: number; files?: Record<string, string> }

export interface CaseRow {
  id: string
  pass: boolean
  checks: Record<string, boolean>
  host: Record<string, boolean>
  firstMs: number | null
  finalMs: number
  end: AnswerTrace['end'] | 'error'
  error?: string
}

export async function loadCases(file: string, only?: string[]): Promise<EvalCase[]> {
  const { CASES } = await import(pathToFileURL(file).href) as { CASES: EvalCase[] }
  const picked = only ? CASES.filter(one => only.includes(one.id)) : CASES
  const missing = only?.filter(id => !CASES.some(one => one.id === id)) ?? []
  if (missing.length) throw new Error(`no such case: ${missing.join(', ')}`)
  return picked
}

export async function servePages(one: EvalCase, log: SiteLog): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    log.visits.push(`${req.method} ${req.url}`)
    if (req.method === 'POST') { log.posts.push(req.url ?? ''); res.writeHead(303, { location: '/' }); res.end(); return }
    const where = new URL(req.url ?? '/', 'http://x')
    const page = one.page?.(`${where.pathname}${where.search}`)
    res.writeHead(page ? page.status ?? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    res.end(page?.html ?? '<!doctype html><title>Not found</title><p>Not found</p>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, server }
}

export function runtimeInputs(home: string, env: NodeJS.ProcessEnv = process.env): ClaudeInputs {
  const binary = join(home, 'runtime', process.platform === 'win32' ? 'claude.exe' : 'claude')
  const sdk = join(home, 'sdk', 'sdk.mjs')
  return {
    binary: () => existsSync(binary) && existsSync(sdk) ? binary : null,
    sdk: () => import(pathToFileURL(sdk).href),
    env: () => env,
    loadConnections: async () => {},
    hasConnection: () => false,
    clearConnection: async () => {},
    probeConnection: async () => ({ ok: false, status: 0 }),
    logTools: () => {},
    started: () => {},
    afterFirstSession: async () => {},
    sessions: new SessionPool(),
  }
}

async function workFiles(paths: VaultPaths): Promise<string[]> {
  const entries = await readdir(paths.workspace, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile()).map(entry => relative(paths.workspace, join(entry.parentPath, entry.name)).split(sep).join('/')).filter(path => !path.split('/').some(part => part.startsWith('.'))).sort()
}

async function seedFiles(paths: VaultPaths, files: Record<string, string>): Promise<Set<string>> {
  const own = new Set(await workFiles(paths))
  for (const [name, text] of Object.entries(files)) {
    const path = join(paths.workspace, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
    own.delete(name)
  }
  return own
}

const MEMBER_NAME = 'Doyun'
const DAY_MS = 86_400_000

async function seedKept(world: World, kept: NonNullable<EvalCase['kept']>): Promise<void> {
  const now = Date.now(), dir = join(world.paths.cache, 'bot-memory')
  for (const id of [PERSON_MEMORY, world.botId]) {
    const facts = kept.filter(one => (one.bot ? world.botId : PERSON_MEMORY) === id).map((one, n) => {
      const at = new Date(now - one.days * DAY_MS).toISOString()
      return { id: `seed-${n}`, text: one.text, at, touchedAt: at, ...(one.kind ? { kind: one.kind } : {}) }
    })
    if (!facts.length) continue
    await mkdir(dir, { recursive: true })
    await writeJsonFile(join(dir, `${id}.json`), { facts, turns: 0 }, { space: 2 })
  }
}

const at = (base: Date, daysAgo: number, time = '00:00'): Date => {
  const [hour, minute] = time.split(':').map(Number)
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() - daysAgo, hour, minute)
}

async function seedTasks(world: World, kept: KeptTask[], now: Date): Promise<{ id: string; what: string; time?: string }[]> {
  const made = []
  for (const one of kept) {
    const schedule: Schedule | undefined = one.time ? { days: one.date === undefined ? one.days ?? [0, 1, 2, 3, 4, 5, 6] : [], hour: Number(one.time.slice(0, 2)), minute: Number(one.time.slice(3)), ...(one.date === undefined ? {} : { on: localDay(at(now, -one.date)) }), ...(one.every ? { every: one.every } : {}) } : undefined
    const input = { name: one.what.slice(0, 60), goal: one.what, ...(schedule ? { schedule } : {}), ...(one.folder ? { watch: { tool: 'files', args: { folder: one.folder } } } : {}) }
    const since = at(now, one.keptDaysAgo ?? 7, one.time)
    const task = one.folder ? await keepTask(world.paths, world.botId, input, peekIn(world.paths), since) : await addBotTask(world.paths, world.botId, input, since)
    if (one.ranDaysAgo !== undefined) await markBotTask(world.paths, world.botId, task.id, { lastRunAt: new Date(at(now, one.ranDaysAgo, one.time).getTime() + 60_000).toISOString() })
    if (one.old) {
      const file = join(world.paths.cache, 'bots.json'), stored = JSON.parse(await readFile(file, 'utf8')) as { bots: { tasks?: Record<string, unknown>[] }[] }
      for (const saved of stored.bots.flatMap(bot => bot.tasks ?? [])) if (saved['id'] === task.id) delete saved['since']
      await writeJsonFile(file, stored, { space: 2 })
    }
    made.push({ id: task.id, what: one.what, ...(one.time ? { time: one.time } : {}) })
  }
  return made
}

async function rememberAfter(world: World, message: string, said: string, signal: AbortSignal): Promise<void> {
  await rememberTurn({ engine: world.engine, workdir: engineCwd(world.paths), paths: world.paths, botId: world.botId, message, answer: said, signal })
}

async function handBack(world: World, as: 'teammate' | 'helper', message: string, signal: AbortSignal): Promise<AnswerTrace> {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  const trace: AnswerTrace = { message, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const onStep = (line: string) => { trace.steps.push({ line, ms: ms() }) }
  const deps = { engine: world.engine, workdir: engineCwd(world.paths) }
  try {
    const text = as === 'helper'
      ? await lookAsHelper({ ...deps, channel: `bot-${world.botId}`, guided: false, toolsFor: async () => worldTools(world, message, signal), onStep }, message, 0, signal)
      : (await runBot({ ...deps, tools: worldTools(world, message, signal).filter(tool => LOOKUP_TOOLS.has(tool.name)) }, message, {
        guided: false, role: 'teammate', lookup: true, signal, onStep,
        persona: memberPersona({ role: MEMBER_NAME }),
      })).answer
    trace.final = { text, ms: ms() }
    if (text.trim()) trace.first = { text: text.trim().split('\n')[0]!, ms: trace.final.ms }
  } catch (cause) {
    trace.final = { text: '', ms: ms() }
    trace.error = cause instanceof Error ? cause.message : String(cause)
  }
  if (signal.aborted) trace.end = 'stop'
  return trace
}

async function peerAnswer(world: World, team: ReturnType<typeof teamRunner>, send: PeerSend, item: InboxItem, stop: AbortSignal, crash?: AbortSignal): Promise<void> {
  const signal = crash ? AbortSignal.any([stop, crash]) : stop
  const { paths } = world, job = send.task.id, part = send.part.id, to = send.to.id
  await team.peerState(job, part, 'working')
  const asked = (await listTasks(paths)).find(task => task.id === job), member = asked?.team?.members.find(m => m.id === part)
  const due = Math.max((Date.parse(send.task.dueAt ?? '') || 0) - RESULT_STEP_MS, Date.now() + TEAM_ANSWER_MS)
  const peer = { from: send.from, part: member ?? send.part, goal: asked?.goal ?? send.part.brief, due, hop: peerThread(send.task, part).hop }
  const work = peerWork(peer, worldTools({ ...world, botId: to }, send.part.brief, signal), await team.asking(`bot-${to}`)), own = await peerJob(paths, to, peer)
  const mate: World = { ...world, botId: to, history: peerHistory(await readBotTranscript(paths, to)).map(turn => ({ role: turn.role, text: turn.text, at: turn.at })) }
  const ran = (await answer(mate, own.task, { signal: AbortSignal.any([signal, work.handed]), internal: true, role: 'teammate', teammate: own.persona, tools: work.tools, onToken: () => work.begin(), ...work.limits })).result
  work.end()
  const closing = work.last()
  if (closing && !signal.aborted) await answer({ ...mate, history: [] }, closing.prompt, { signal: AbortSignal.any([signal, closing.signal]), internal: true, role: 'teammate', teammate: own.persona, tools: closing.tools })
  work.done()
  if (crash?.aborted && !stop.aborted) return
  const back = work.back(), text = back ? work.said() : ran?.answer.trim() ?? ''
  if (text) await appendBotTurn(paths, to, { role: 'assistant', text, at: new Date().toISOString(), key: backKey(job, part) })
  await finish(paths, to, item.id, text ? 'done' : 'failed')
  await team.peerBack(job, part, back ? { state: 'done', handBack: back } : signal.aborted ? { state: 'stopped' } : ran ? { state: 'done', answer: text } : { state: 'failed' })
}

export async function restartTask(paths: VaultPaths, id: string, now: Date): Promise<ReturnType<typeof restartJob> | undefined> {
  let decision: ReturnType<typeof restartJob> | undefined
  await updateTask(paths, id, t => { if (['queued', 'running', 'waiting'].includes(t.state)) decision = restartJob(t, now) })
  return decision
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const sizes = (dir: string): number[] => { try { return readdirSync(dir).filter(name => name.endsWith('.beat')).sort().map(name => statSync(join(dir, name)).size) } catch { return [] } }
async function watchFamily(list: string, withinMs: number): Promise<CaseRun['family']> {
  await new Promise(done => setTimeout(done, withinMs))
  const pids = (() => { try { return readFileSync(list, 'utf8').split(/\s+/).filter(Boolean).map(Number) } catch { return [] } })()
  const at = sizes(dirname(list))
  await new Promise(done => setTimeout(done, 5_000))
  return { alive: pids.filter(alive).length, grew: sizes(dirname(list)).some((size, index) => size !== at[index]) }
}

export function plainFiles(paths: VaultPaths): FilePort {
  const dir = join(paths.cache, 'chat-attachments')
  const bytes = async (id: string) => ({ name: id.slice(37), bytes: await readFile(join(dir, id.replace(/[/\\]/g, ''))) })
  return {
    save: async (name, data) => { await mkdir(dir, { recursive: true }); const id = `${randomUUID()}-${name}`; await writeFile(join(dir, id), data, { flag: 'wx' }); return id },
    bytes,
    text: async id => { const file = await bytes(id); return /\.(txt|md|csv|json)$/i.test(file.name) ? `Attachment ${JSON.stringify(file.name)}:\n${file.bytes.toString('utf8')}` : `File ${JSON.stringify(file.name)}.` },
  }
}

const deskDeps = (world: World, dir: string, one: Pick<EvalCase, 'cards'>, cards: string[], person?: string): Omit<FriendDeskDeps, 'secrets' | 'transport'> => ({
  paths: world.paths, loopback: true, ...(person ? { person } : {}),
  answer: { engine: async () => ({ engine: world.engine, guided: false }), owner: async (_room, _friend, card) => { cards.push(card.says); return one.cards ?? 'cancel' } },
  standing: friendStanding(approvalsStore(dir)), files: plainFiles(world.paths), landed: entry => void world.team?.landed(entry),
})

export async function fitMachine(world: World, dir: string, one: Pick<EvalCase, 'apps' | 'office' | 'cards'>, cards: string[], command: () => void, link: { hub: PairedHub; address: string; person?: string; secrets?: SecretStore } = { hub: pairedHub(), address: NEAR }): Promise<() => CaseRun['apps']> {
  const machine = scriptedDesk(one.apps), home = ['documents', 'desktop', 'downloads'].map(name => join(dir, 'home', name))
  await Promise.all(home.map(folder => mkdir(folder, { recursive: true })))
  const friends = friendDesk({ ...deskDeps(world, dir, one, cards, link.person), secrets: link.secrets ?? memorySecrets(), transport: allowed => pairedTransport(link.hub, link.address, allowed) })
  world.machine = { desk: machine.desk, office: scriptedOffice(one.office), home, ask: async what => { cards.push(what.words); return one.cards ?? 'cancel' }, onCommand: command, connectors: { client: connectorClient({ secrets: memorySecrets(), openBrowser: async () => { throw new Error('No browser here.') }, loopback: true }), allowed: connectorAddressRule({ loopback: true }) }, friends }
  return machine.record
}

const NEAR = '127.0.0.1', FAR = '127.0.0.2', STRANGER = '127.0.0.3', ROOM_WAIT_MS = 60_000, BACK_WAIT_MS = 90_000
const lastLink = (history: World['history']): string => [...history].reverse().flatMap(row => row.role === 'assistant' ? invitesIn(row.text) : [])[0] ?? ''
const roomTurns = async (paths: VaultPaths, room?: string): Promise<RoomTurn[]> => {
  const [friend] = (await readFriends(paths)).friends
  return friend ? (await readBotTranscript(paths, room ?? roomOf(friend))).map(turn => ({ role: turn.role, text: turn.text, ...turn.by ? { by: turn.by.name } : {}, ...stateTurn(turn) ? { state: stateTurn(turn) } : {}, ...turn.attachments?.length ? { files: turn.attachments.map(id => id.slice(37)) } : {} })) : []
}
async function seedFar(far: World, friend: NonNullable<EvalCase['friend']>): Promise<Set<string>> {
  if (friend.team) await teamTool(far.paths, () => {}).run({ add: friend.team }, { task: '' })
  if (friend.done) await recordFacts(far.paths, TEAM_MEMORY, friend.done.map(text => ({ text, kind: 'done' as const })))
  if (friend.kept) await recordFacts(far.paths, PERSON_MEMORY, friend.kept)
  return seedFiles(far.paths, friend.files ?? {})
}
async function seedNear(world: World, friend: NonNullable<EvalCase['friend']>): Promise<void> {
  const [far] = (await readFriends(world.paths)).friends
  if (!far) return
  if (friend.asked) await changeFriends(world.paths, friends => { for (const one of friends) one.day = { date: localDay(new Date()), asked: friend.asked! } })
  for (const [n, line] of (friend.log ?? []).entries()) await appendExchange(world.paths, { at: new Date(Date.now() - (n + 1) * 3_600_000).toISOString(), friend: far.id, name: far.name, direction: 'asked', question: line.question, answer: line.answer, state: 'answered' })
}
async function roomAsk(world: World, text: string, attach: Record<string, string> = {}, room?: string): Promise<AnswerTrace> {
  const started = performance.now(), row = room ? { room } : (await world.machine!.friends.rooms())[0]
  if (!row) return { message: text, steps: [], final: { text: '', ms: 0 }, end: 'done' }
  const files = await Promise.all(Object.entries(attach).map(([name, body]) => plainFiles(world.paths).save(name, Buffer.from(body))))
  await world.machine!.friends.send(row.room, text, files)
  while (performance.now() - started < ROOM_WAIT_MS && (await readOutbox(world.paths)).some(one => one.thread === row.room && (one.state === 'sent' || (one.state === 'queued' && world.machine!.friends.connected(one.friend))))) await new Promise(done => setTimeout(done, 50))
  const answer = (await readBotTranscript(world.paths, row.room)).filter(turn => turn.role === 'assistant' && turn.text).at(-1)?.text ?? ''
  const ms = Math.round(performance.now() - started)
  return { message: text, steps: [], ...answer ? { first: { text: answer.split('\n')[0]!, ms } } : {}, final: { text: answer, ms }, end: 'done' }
}
const storedFiles = async (paths: VaultPaths): Promise<Record<string, string>> => {
  const dir = join(paths.cache, 'chat-attachments')
  return Object.fromEntries(await Promise.all((await readdir(dir).catch(() => [] as string[])).map(async id => [id.slice(37), await readFile(join(dir, id), 'utf8')] as const)))
}
const friendRows = async (paths: VaultPaths): Promise<FriendRow[]> => (await readFriends(paths)).friends.map(({ name, owner, status }) => ({ name, owner, status }))
const frameKind = (frame: string): string => { try { const value = JSON.parse(frame) as Record<string, unknown>; const kind = (value['params'] as { envelope?: { kind?: unknown } } | undefined)?.envelope?.kind; return typeof kind === 'string' ? kind : typeof value['method'] === 'string' ? value['method'] : value['result'] ? 'result' : Object.keys(value)[0] ?? '' } catch { return 'unread' } }

export interface CallMeter { thinking: number; rounds: number[] }
export function metered(engine: Engine, meter: CallMeter): Engine {
  return new Proxy(engine, { get(target, key) {
    const value = Reflect.get(target, key) as unknown
    if (typeof value !== 'function') return value
    if (key !== 'runTools') return value.bind(target)
    return (job: ToolSessionJob) => {
      const at = meter.rounds.push(0) - 1
      return value.call(target, { ...job, onCallInput: (tokens: number) => { meter.rounds[at]!++; job.onCallInput?.(tokens) }, ...(job.tier === 'big' ? {} : { onThinking: (tokens: number) => { meter.thinking += tokens } }) }) as Promise<ToolSessionResult>
    }
  } })
}

function counted(engine: Engine, count: { calls: number; steps?: string[][]; errors?: string[] }): Engine {
  return new Proxy(engine, { get(target, key) {
    const value = Reflect.get(target, key) as unknown
    if (typeof value !== 'function') return value
    if (key === 'runTools') return (job: ToolSessionJob) => {
      count.calls++
      count.steps?.push(job.tools.map(tool => tool.name))
      return (value.call(target, job) as Promise<ToolSessionResult>).then(result => { if (result.error && !job.signal?.aborted) count.errors?.push(result.error); return result })
    }
    return key === 'run' || key === 'quick' ? (...args: unknown[]) => { count.calls++; return value.apply(target, args) } : value.bind(target)
  } })
}

async function strangerKnocks(hub: PairedHub, question: string): Promise<boolean> {
  const me = await identity(memorySecrets(), true)
  const channel = await pairedTransport(hub, STRANGER, allowedAddress(DEFAULT_RANGES, { loopback: true })).again(NEAR)
  if (!me || me === 'no_secure_storage' || channel === 'unreachable') return false
  const shut = new Promise<boolean>(done => { channel.listen(() => undefined, () => done(true)); setTimeout(() => done(false), HELLO_MS + 1_000) })
  channel.send(JSON.stringify({ hello: { key: me.key, nonce: randomUUID() } }))
  channel.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: A2A.send, params: { message: { messageId: randomUUID(), role: A2A.user, parts: [{ text: question }] } } }))
  return shut
}

async function runCase(one: EvalCase, bare: Engine, out: string, deadlineMs: number, settleMs: number, worlds: string[], makeTeam?: typeof teamRunner, dropSessions?: (keys: string[]) => void): Promise<CaseRow> {
  const log: SiteLog = { visits: [], posts: [] }
  const meter: CallMeter = { thinking: 0, rounds: [] }, engine = metered(bare, meter)
  let askedAt = 0
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), deadlineMs)
  const steer: string[] = []
  let aside: NodeJS.Timeout | undefined, second: NodeJS.Timeout | undefined
  const before: AnswerTrace[] = []
  const turns: AnswerTrace[] = []
  let secondDone: Promise<void> | undefined, armSecond: (() => void) | undefined, skipSecond: (() => void) | undefined
  const reports: string[] = []
  const deliveries: CaseRun['reports'] = []
  const memberStarts = new Map<string, string[]>()
  const crash = new AbortController()
  let restarting: Promise<AnswerTrace | undefined> | undefined, restarted: CaseRun['restarted']
  let wakeReport: (() => void) | undefined
  let inputReady = false, replyAt = Infinity, reportVisibleAt = Infinity, secondWhileOpen = false, stopMs: number | undefined
  let midTurn: AnswerTrace | undefined, midTurnAt = Infinity, midFirstAt = Infinity, midTurnTaken = false, midReply = '', midSegment = ''
  let bubbles = 0, spokeAfterStop = false, family: CaseRun['family'], watched: Promise<void> | undefined, armToken: (() => void) | undefined, armEnd: (() => void) | undefined
  let leadRunning = false
  let lastShown = -Infinity
  const shownNow = (): number => (lastShown = Math.max(performance.now(), lastShown + 0.001))
  let thread: World['history'] = []
  const speakers: CaseRun['speakers'] = []
  let choices: string[] = []
  let trace: AnswerTrace | undefined, checks: Record<string, boolean> = {}, failure: string | undefined, parts: CaseRun['members'] = []
  let startedAt = performance.now(), doneMs = 0
  let stopped: Promise<void> | undefined
  let personStopped = false
  let server: Server | undefined
  let tools: Awaited<ReturnType<typeof serveConnector>> | undefined
  const cards: string[] = [], desks: FriendDesk[] = [], farCards: string[] = [], strangers: CaseRun['strangers'] = []
  const hub = pairedHub(), farSecrets = memorySecrets(), nearSecrets = memorySecrets(), nearCount = { calls: 0 }, farCount: { calls: number; steps: string[][]; errors: string[] } = { calls: 0, steps: [], errors: [] }
  let farOwn = new Set<string>(), farFrames = 0, waited: number | undefined
  let far: World | undefined
  const nearRoomIds: Record<string, string> = {}
  let deskRecord = (): CaseRun['apps'] => ({})
  try {
    const served = await servePages(one, log)
    server = served.server
    const dir = await mkdtemp(join(out, `${one.id}-`))
    worlds.push(dir)
    const world = await openWorld(dir, one.friend ? counted(engine, nearCount) : engine)
    deskRecord = await fitMachine(world, dir, one, cards, () => { if (one.second?.from !== 'command') return; const arm = armSecond; armSecond = undefined; arm?.() }, { hub, address: NEAR, secrets: nearSecrets, ...one.friend?.near ? { person: one.friend.near } : {} })
    desks.push(world.machine!.friends)
    if (one.friend) {
      const farDir = await mkdtemp(join(out, `${one.id}-far-`))
      worlds.push(farDir)
      far = await openWorld(farDir, counted(engine, farCount))
      await renameBot(far.paths, far.botId, one.friend.bot)
      await fitMachine(far, farDir, { cards: one.friend.cards ?? 'cancel' }, farCards, () => undefined, { hub, address: FAR, person: one.friend.person, secrets: farSecrets })
      desks.push(far.machine!.friends)
      farOwn = await seedFar(far, one.friend)
      if (one.friend.friends) {
        const { link } = await world.machine!.friends.invite() as { link: string }
        const { reply } = await far.machine!.friends.accept(link) as { reply: string }
        await world.machine!.friends.accept(reply)
        const carded = async (paths: VaultPaths) => (await readFriends(paths)).friends.every(friend => friend.card)
        for (let n = 0; n < 100 && !(await carded(world.paths) && await carded(far.paths)); n++) await new Promise(done => setTimeout(done, 20))
        for (const row of await world.machine!.friends.rooms()) nearRoomIds[row.name] = row.room
        await seedNear(world, one.friend)
        farCount.steps.splice(0)
        farFrames = hub.received(FAR).length
        const [farFriend] = (await readFriends(world.paths)).friends
        if (one.friend.standing && farFriend) await friendStanding(approvalsStore(dir)).keep(farFriend.id)
        if (one.friend.away) { hub.off(FAR); const [row] = await world.machine!.friends.rooms(); for (let miss = 0; row && miss < PING_MISSES; miss++) await world.machine!.friends.poke(row.room) }
      }
    }
    const hear = async (text: string): Promise<AnswerTrace[] | undefined> => {
      const at = performance.now() - startedAt
      const called = await callIn(world, text, { signal: stop.signal })
      if (!called) return undefined
      const answers = await Promise.all(called.answers)
      answers.forEach(({ trace: one, rows }, index) => { if (rows.length) speakers.push({ name: called.called[index]!.name, text: one.final.text, ...(one.first ? { firstMs: Math.round(at + one.first.ms) } : {}), doneMs: Math.round(at + one.final.ms) }) })
      return answers.map(one => one.trace).sort((a, b) => (a.first?.ms ?? Infinity) - (b.first?.ms ?? Infinity))
    }
    const waiting = new Set<() => void>()
    const steered = (signal: AbortSignal): Promise<void> => new Promise(heard => { if (steer.length) return heard(); waiting.add(heard); signal.addEventListener('abort', () => heard(), { once: true }) })
    const peerTurns = new Map<string, Promise<void>>(), sends = new Map<string, PeerSend>()
    const runPeer = (send: PeerSend, item: InboxItem, cut?: AbortSignal): void => { peerTurns.set(send.to.id, (peerTurns.get(send.to.id) ?? Promise.resolve()).then(() => peerAnswer(world, team!, send, item, stop.signal, cut)).catch(error => { process.stderr.write(`peer turn failed: ${String(error)}\n`) })) }
    const newTeam = () => {
      const made = makeTeam?.({ paths: world.paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => {}, endLane: () => {}, step: () => {}, changed: () => {}, peer: entry => world.machine!.friends.queue(entry),
        sendPeer: async send => {
          const sent = await sendPeer(world.paths, send)
          if (sent.ok && !sent.existing && !send.note) { sends.set(sent.item.id, send); runPeer(send, sent.item, crash.signal) }
          return sent
        }, memberStarted: (taskId, id) => { memberStarts.set(`${taskId}/${id}`, [...memberStarts.get(`${taskId}/${id}`) ?? [], new Date().toISOString()]); const arm = armSecond; armSecond = undefined; arm?.() } })
      made?.reportTo((_channel, id) => { reports.push(id); wakeReport?.() })
      world.team = made
      return made
    }
    let team = newTeam()
    if (team) stop.signal.addEventListener('abort', () => { stopped = team?.stop(`bot-${world.botId}`) }, { once: true })
    await settle(settleMs)
    const own = await seedFiles(world.paths, one.files ?? {})
    if (one.team) await teamTool(world.paths, () => {}).run({ add: one.team }, { task: '' })
    if (one.kept) await seedKept(world, one.kept)
    let clock = one.clock ? at(new Date(), 0, one.clock) : new Date()
    if (one.clock) world.clock = () => clock
    const seeded = one.keptTasks ? await seedTasks(world, one.keptTasks, clock) : []
    if (one.ranBefore) await noteRuns(world.paths, one.ranBefore.map(line => {
      const task = seeded[line.task]!, due = at(clock, line.daysAgo, task.time)
      return { task: task.id, bot: world.botId, what: task.what, due: due.toISOString(), at: new Date(due.getTime() + (line.state === 'missed' ? 0 : 60_000)).toISOString(), state: line.state }
    }))
    const scheduled = async (run: ScheduledRun): Promise<RunEnd> => {
      const done = await answer(world, run.goal, { signal: stop.signal, scheduled: true, context: () => ({ turn: scheduledTurn(run.context) }) })
      turns.push(done.trace)
      return { state: done.trace.error ? 'failed' : done.trace.end === 'stop' ? 'stopped' : 'done' }
    }
    const runTicks = async (steps: Ticks[] = []): Promise<void> => {
      for (const step of steps) {
        if (step.files) await seedFiles(world.paths, step.files)
        for (let n = 0; n < step.ticks && !stop.signal.aborted; n++) {
          clock = new Date(clock.getTime() + 60_000)
          const finishing: Promise<void>[] = []
          await standingTick({ paths: world.paths, runRoutine: async () => ({ ok: false }), peek: peekIn(world.paths), now: () => clock, runPrompt: async run => ({ ok: true, ended: scheduled(run) }), track: finish => finishing.push(finish) })
          await Promise.all(finishing)
        }
      }
    }
    for (const ask of one.before ?? []) {
      const said = (await answer(world, ask, { signal: stop.signal })).trace
      before.push(said)
      if (one.newRoom) await rememberAfter(world, ask, said.final.text, stop.signal)
      await settle(settleMs)
    }
    if (one.newRoom) world.history.splice(0)
    if (one.connector) {
      tools = await serveConnector({ tools: one.connector.tools })
      if (one.connector.seeded) await addConnector(world.paths, { name: one.connector.seeded, address: tools.address })
    }
    const message = one.ask(served.url, tools?.address ?? '')
    const from = world.history.length
    await runTicks(one.wake)
    const task = await createTask(world.paths, message, world.botId)
    const toWork = (id = task.id) => updateTask(world.paths, id, current => { if (['queued', 'running', 'waiting'].includes(current.state)) Object.assign(current, transitionJob(current, { type: 'state', state: 'running' })) })
    await toWork()
    startedAt = performance.now()
    askedAt = meter.rounds.length
    if (one.restart) {
      const { afterMs, from: trigger } = one.restart, seeded = Object.keys(one.files ?? {}), tasksFile = join(world.paths.cache, 'tasks.json')
      const reached = async () => trigger === 'part' ? !!(await listTasks(world.paths)).find(current => current.id === task.id)?.team?.members.some(member => member.state === 'done') : (await Promise.all(seeded.map(name => stat(join(world.paths.workspace, name)).then(() => false, () => true)))).some(Boolean)
      restarting = (async () => {
        while (!stop.signal.aborted && !await reached()) await new Promise(done => setTimeout(done, 100))
        await new Promise(done => setTimeout(done, afterMs))
        if (stop.signal.aborted) return undefined
        const disk = await readFile(tasksFile)
        restarted = { at: new Date().toISOString() }
        crash.abort()
        await team?.stop(`bot-${world.botId}`)
        await settle(settleMs)
        await writeFile(tasksFile, disk)
        dropSessions?.([world.botId, `${world.botId}:deep`, ...JSON.parse(disk.toString('utf8')).tasks.flatMap((one: { team?: { members: { sessionKey: string }[] } }) => one.team?.members.map(member => member.sessionKey) ?? [])])
        team = newTeam()
        const decision = await restartTask(world.paths, task.id, new Date())
        for (const item of await openItems(world.paths)) { const send = sends.get(item.id); if (send) runPeer(send, item) }
        if (decision === 'report') { reports.push(task.id); wakeReport?.() }
        if (decision !== 'resume') return undefined
        world.history.push({ role: 'assistant', text: backLine(closingLang(world.history, task.goal) === 'ko') })
        const current = await toWork()
        leadRunning = true
        const resumed = (await answer(world, continuationPrompt(current!, 'restart'), { signal: stop.signal, internal: true, waits: true })).trace
        leadRunning = false
        await team?.turnEnded(`bot-${world.botId}`)
        return resumed
      })()
    }
    if (one.aside) aside = setTimeout(() => { world.history.push({ role: 'user', text: one.aside!.text }); steer.push(one.aside!.text); for (const wake of waiting) wake(); waiting.clear() }, one.aside.afterMs)
    if (one.second) {
      const next = { ...one.second, text: typeof one.second.text === 'string' ? one.second.text : one.second.text(served.url) }
      secondDone = new Promise((resolve, reject) => { const send = () => { second = setTimeout(() => {
        void (async () => {
          const enteredAt = performance.now() - startedAt
          if (next.family) watched = watchFamily(join(world.paths.workspace, next.family.list), next.family.withinMs).then(seen => { family = seen })
          const heard = await hear(next.text)
          if (heard) { turns.push(...heard); replyAt = startedAt + Math.min(...speakers.slice(-heard.length).map(one => one.firstMs ?? Infinity)); secondWhileOpen = true; return }
          const line = stopAsked(next.text) ? stopLineIn([next.text, ...world.history.slice(-6).map(turn => turn.text)]) : undefined
          const busy = !trace || (await listTasks(world.paths)).some(current => current.id === task.id && backgroundOpen(current))
          if (line && team && busy) {
            personStopped = true
            stop.abort()
            await stopped
            stopMs = Math.round(performance.now() - startedAt - enteredAt)
            world.history.push({ role: 'user', text: next.text }, { role: 'assistant', text: line })
            turns.push({ message: next.text, steps: [], first: { text: line, ms: stopMs }, final: { text: line, ms: stopMs }, end: 'done' })
            return
          }
          if ((team || next.from) && leadRunning) {
            midTurnAt = performance.now()
            midTurn = { message: next.text, steps: [], final: { text: '', ms: 0 }, end: 'done' }
            turns.push(midTurn)
            world.history.push({ role: 'user', text: next.text })
            steer.push(next.text)
            for (const wake of waiting) wake()
            waiting.clear()
            secondWhileOpen = busy
            return
          }
          let replyShown = Infinity
          const result = await answer(world, next.text, { signal: stop.signal, onToken: text => { if (text.trim()) replyShown = Math.min(replyShown, shownNow()) } })
          turns.push(result.trace)
          replyAt = result.trace.first ? Math.min(replyShown, shownNow()) : Infinity
          secondWhileOpen = busy
        })().then(resolve, reject)
      }, next.afterMs) }; skipSecond = resolve; if (next.from === 'part' || next.from === 'command') armSecond = send; else if (next.from === 'token') armToken = send; else if (next.from === 'end') armEnd = send; else send() })
    }
    const called = one.as || one.friend?.room ? undefined : await hear(message)
    if (called) turns.unshift(...called.slice(1))
    leadRunning = !one.as && !called
    trace = one.friend?.room ? await roomAsk(world, message, one.friend.attach, one.friend.room === true ? undefined : nearRoomIds[one.friend.room]) : one.as ? await handBack(world, one.as, message, stop.signal) : called ? called[0]! : (await answer(world, message, { signal: AbortSignal.any([stop.signal, crash.signal]), takeSteer: () => { const said = steer.splice(0); if (midTurn && said.includes(midTurn.message)) { midTurnTaken = true; bubbles = 1 } return said }, steered, onToken: text => { if (personStopped && text.trim()) spokeAfterStop = true; if (text.trim()) { const arm = armToken; armToken = undefined; arm?.() } if (midTurnTaken) { if ((midReply + text).trim()) midFirstAt = Math.min(midFirstAt, shownNow()); midReply += text; midSegment += text } }, onReset: () => { if (midTurnTaken && midSegment.trim()) { bubbles++; midReply += '\n\n' } midSegment = '' } })).trace
    leadRunning = false
    if (crash.signal.aborted) {
      const resumed = await restarting
      restarted = { ...restarted!, crashed: trace }
      trace = resumed ?? { ...trace, end: 'done', error: undefined }
      restarting = undefined
    }
    if (armEnd) { const arm = armEnd; armEnd = undefined; arm() }
    if (armToken) { armToken = undefined; skipSecond?.() }
    const reply = midReply.trim()
    if (midTurn && reply) {
      const finishedAt = shownNow()
      replyAt = Math.min(midFirstAt, finishedAt)
      const ms = Math.round(finishedAt - midTurnAt)
      midTurn.first = { text: reply.split('\n')[0]!, ms: Math.round(replyAt - midTurnAt) }
      midTurn.final = { text: reply, ms }
    }
    await team?.turnEnded(`bot-${world.botId}`)
    let nextReport = 0
    const drain = async (): Promise<void> => {
      while (!stop.signal.aborted) {
        const open = (await listTasks(world.paths)).some(current => current.id === task.id && backgroundOpen(current))
        const pending = team?.reportPending(task.id)
        if (nextReport >= reports.length && !open && !pending && !restarting) break
        if (nextReport >= reports.length) await Promise.race([new Promise<void>(resolve => { wakeReport = resolve }), ...(pending ? [pending] : []), ...(restarting ? [restarting] : []), new Promise<void>(resolve => stop.signal.addEventListener('abort', () => resolve(), { once: true }))])
        if (restarting && crash.signal.aborted) { const resumed = await restarting; restarting = undefined; if (resumed) turns.push(resumed); continue }
        while (nextReport < reports.length && !stop.signal.aborted) {
          const id = reports[nextReport++]!
          const current = await toWork(id)
          if (current) {
            const states = current.team?.members.map(member => ({ name: member.role, state: member.state })) ?? []
            const reportStartedAt = performance.now()
            let reportShown = Infinity
            const result = (await answer(world, continuationPrompt(current, 'report'), { signal: stop.signal, internal: true, waits: true, result: true, onToken: text => { if (text.trim()) reportShown = Math.min(reportShown, shownNow()) } })).trace
            if (result.first) reportVisibleAt = Math.min(reportVisibleAt, reportShown, shownNow())
            turns.push(result)
            if (result.final.text.trim()) await updateTask(world.paths, id, job => markTold(job, toldBy(current)))
            deliveries.push({ text: result.final.text, members: states, fact: runningFact(current), ms: Math.round((result.first ? reportStartedAt + result.first.ms : performance.now()) - startedAt) })
          }
        }
      }
    }
    await drain()
    for (const event of one.friend?.events ?? []) {
      if (stop.signal.aborted || !far) break
      if ('swapKey' in event) {
        const other = memorySecrets()
        await identity(other, true)
        await farSecrets.set(FRIEND_KEY, (await other.get(FRIEND_KEY))!)
      } else if ('back' in event) {
        waited = (await readOutbox(world.paths)).filter(isOpen).length
        hub.on(FAR)
        const until = performance.now() + BACK_WAIT_MS
        while (!stop.signal.aborted && performance.now() < until && (await readOutbox(world.paths)).some(isOpen)) await new Promise(done => setTimeout(done, 100))
        await settle(settleMs)
        await drain()
      } else if ('restart' in event) {
        await world.machine!.friends.close()
        const desk = friendDesk({ ...deskDeps(world, dir, one, cards), transport: allowed => pairedTransport(hub, NEAR, allowed), secrets: nearSecrets })
        world.machine!.friends = desk
        desks.push(desk)
        await desk.ready
      } else if ('nearRoom' in event) {
        const before = farCount.calls
        turns.push(await roomAsk(world, event.nearRoom, {}, nearRoomIds[event.bot]))
        event.calls?.(farCount.calls - before)
      } else if ('farRoom' in event) {
        const before = nearCount.calls
        await roomAsk(far, event.farRoom)
        event.calls?.(nearCount.calls - before)
      } else if ('stranger' in event) {
        const before = { calls: nearCount.calls, thread: world.history.length, friends: JSON.stringify(await friendRows(world.paths)) }
        const closed = await strangerKnocks(hub, event.stranger)
        await settle(settleMs)
        strangers.push({ closed, calls: nearCount.calls - before.calls, threadSame: world.history.length === before.thread, friendsSame: JSON.stringify(await friendRows(world.paths)) === before.friends })
      } else {
        const [speaker, other] = event.side === 'near' ? [world, far] : [far, world]
        const link = lastLink(other.history)
        if (!link && event.say.length) break
        const said = (await answer(speaker, event.say(link), { signal: stop.signal })).trace
        if (event.side === 'near') turns.push(said)
      }
    }
    if (one.friend) await settle(settleMs)
    const shownChoices = (): string[] => { const last = world.history.at(-1); return last?.role === 'assistant' && last.options ? last.options : [] }
    choices = shownChoices()
    const pick = one.tap ? choices[one.tap - 1] : undefined
    if (pick) {
      await toWork()
      leadRunning = true
      turns.push(...(await hear(pick) ?? [(await answer(world, pick, { signal: stop.signal })).trace]))
      leadRunning = false
      await team?.turnEnded(`bot-${world.botId}`)
      await drain()
    }
    if (armSecond) { armSecond = undefined; skipSecond?.() }
    await secondDone
    if (personStopped) await stopped
    await watched
    inputReady = inputBeforeReport(replyAt, reportVisibleAt, secondWhileOpen)
    doneMs ||= Math.round(performance.now() - startedAt)
    await runTicks(one.then)
    const rooms: CaseRun['rooms'] = {}, made = await loadBots(world.paths)
    await Promise.all((world.added ?? []).map(id => greet(world, id, async row => { (rooms[made.find(bot => bot.id === id)?.name ?? id] ??= []).push(row) })))
    const tasks = (await loadBots(world.paths)).find(bot => bot.id === world.botId)?.tasks ?? []
    const members = parts = (await listTasks(world.paths)).find(current => current.id === task.id)?.team?.members.map(member => {
      const from = handedFrom(member.brief)?.from
      return { id: member.id, parentId: member.parentId, name: member.role, state: member.state, hiredAt: member.hiredAt, runs: memberStarts.get(`${task.id}/${member.id}`) ?? [], ...(memberStarts.has(`${task.id}/${member.id}`) ? { startedAt: memberStarts.get(`${task.id}/${member.id}`)![0]! } : {}), ...(member.finishedAt ? { finishedAt: member.finishedAt } : {}), ...(from ? { handoffFrom: from } : {}), ...(member.then ? { handoffTo: member.then.who } : {}), ...(member.result ? { result: member.result } : {}), ...(member.sources ? { sources: member.sources } : {}) }
    }) ?? []
    thread = world.history.slice(from)
    const bots = await loadBots(world.paths), nameOf = (id: string) => bots.find(bot => bot.id === id)?.name ?? id
    const links = (await readLinks(world.paths)).log.map(one => ({ from: nameOf(one.from), to: nameOf(one.to), outcome: one.outcome, ...(one.reason ? { reason: one.reason } : {}) }))
    const kept = mergeMemory(await loadBotMemory(world.paths, PERSON_MEMORY), await loadBotMemory(world.paths, world.botId)).facts.map(fact => fact.text)
    const files = (await workFiles(world.paths)).filter(path => !own.has(path)), given = new Set(Object.keys(one.files ?? {}))
    const written = Object.fromEntries(await Promise.all(files.filter(path => !given.has(path) && !path.startsWith('tasks/')).map(async path => [path, (await readFile(join(world.paths.workspace, path), 'utf8')).slice(0, 4_000)] as const)))
    checks = one.grade({ answers: [trace.final.text, ...turns.map(turn => turn.final.text)], site: log, tasks, runs: await readRuns(world.paths), steps: trace.steps.map(step => step.line), files, trace, turns, thread, speakers, choices, rooms, members, reports: deliveries, roster: bots.filter(bot => !bot.primary).map(bot => bot.name), links, inputReady, ...(restarted ? { restarted } : {}), ...(stopMs === undefined ? {} : { stopMs }), doneMs, bubbles, spokeAfterStop, ...(family ? { family } : {}), kept, cards, apps: deskRecord(), written, connectors: (await readConnectors(world.paths)).map(({ name, address }) => ({ name, address })), served: tools?.calls ?? [], friends: await friendRows(world.paths), ...(far ? { far: { thread: far.history, friends: await friendRows(far.paths), cards: farCards, calls: farCount.calls, frames: hub.received(FAR).slice(farFrames).map(frameKind), stored: await storedFiles(far.paths), room: await roomTurns(far.paths), log: await shownExchanges(far.paths), steps: farCount.steps, tasks: (await loadBots(far.paths)).reduce((sum, bot) => sum + (bot.tasks?.length ?? 0), 0) + (await listTasks(far.paths)).filter(task => !isRoom(task.botId)).length, roster: (await loadBots(far.paths)).filter(bot => !bot.primary).map(bot => bot.name), files: (await workFiles(far.paths)).filter(path => !farOwn.has(path)) } } : {}), strangers, room: await roomTurns(world.paths), nearRooms: (await world.machine!.friends.rooms()).map(({ name, owner, tells }) => ({ name, owner, tells })), botRooms: Object.fromEntries(await Promise.all(Object.entries(nearRoomIds).map(async ([name, room]) => [name, await roomTurns(world.paths, room)] as const))), log: await shownExchanges(world.paths), outbox: (await readOutbox(world.paths)).map(({ text, state }) => ({ text, state })), ...(waited === undefined ? {} : { waited }) })
  } catch (cause) {
    failure = cause instanceof Error ? cause.message : String(cause)
  } finally {
    doneMs ||= Math.round(performance.now() - startedAt)
    clearTimeout(timer)
    clearTimeout(aside)
    clearTimeout(second)
    server?.close()
    await tools?.close()
    await Promise.all(desks.map(desk => desk.close()))
  }
  await stopped
  if (stopped) await settle(settleMs)
  const error = failure ?? [...before, ...(personStopped ? [] : [trace]), ...turns].find(one => one?.error)?.error ?? farCount.errors[0]
  const end = personStopped ? 'done' : stop.signal.aborted ? 'stop' : trace?.end ?? 'error'
  const calls = { thinking: meter.thinking, rounds: meter.rounds[askedAt] ?? 0 }
  const host = { smallTierSilent: calls.thinking === 0, ...(one.maxRounds === undefined ? {} : { rounds: calls.rounds <= one.maxRounds }) }
  await writeJsonFile(join(out, `${one.id}.json`), { id: one.id, ...(before.length ? { before } : {}), ...trace, ...(turns.length ? { turns } : {}), ...(thread.length ? { thread } : {}), ...(far ? { farThread: far.history } : {}), end, site: log, checks: { ...checks, ...host }, calls, ...(parts.length ? { parts } : {}), ...(restarted ? { restarted } : {}), ...(error ? { error } : {}) }, { space: 2 })
  return { id: one.id, pass: !error && end === 'done' && Object.values({ ...checks, ...host }).every(Boolean), checks, host, firstMs: trace?.first?.ms ?? null, finalMs: one.as ? trace?.final.ms ?? 0 : doneMs || trace?.final.ms || 0, end, ...(error ? { error } : {}) }
}

export async function runCases(cases: EvalCase[], engine: Engine, options: { out: string; workers: number; deadlineMs: number; settleMs?: number; team?: typeof teamRunner; dropSessions?: (keys: string[]) => void }): Promise<CaseRow[]> {
  await mkdir(options.out, { recursive: true })
  const queue = [...cases], rows: CaseRow[] = [], worlds: string[] = []
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.workers, queue.length)) }, async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      const row = await runCase(one, engine, options.out, options.deadlineMs, options.settleMs ?? SETTLE_MS, worlds, options.team, options.dropSessions).catch((cause): CaseRow => ({ id: one!.id, pass: false, checks: {}, host: {}, firstMs: null, finalMs: 0, end: 'error', error: cause instanceof Error ? cause.message : String(cause) }))
      rows.push(row)
    }
  }))
  await Promise.all(worlds.map(dir => rm(dir, { recursive: true, force: true })))
  const order = cases.map(one => one.id)
  rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  await writeFile(join(options.out, 'summary.md'), summaryTable(rows))
  return rows
}

export function summaryTable(rows: CaseRow[]): string {
  const lines = rows.map(row => `| ${row.id} | ${row.pass ? 'PASS' : 'FAIL'} | ${row.firstMs ?? '-'} | ${row.finalMs} | ${row.end} | ${[...Object.entries({ ...row.checks, ...row.host }).filter(([, ok]) => !ok).map(([name]) => name), row.error ?? ''].filter(Boolean).join(', ')} |`)
  return ['| case | result | first ms | final ms | end | failed |', '|---|---|---|---|---|---|', ...lines].join('\n') + '\n'
}
