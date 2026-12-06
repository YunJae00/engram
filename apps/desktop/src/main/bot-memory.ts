import {
  collectResult,
  forgetFactText,
  mergeMemory,
  PERSON_MEMORY,
  PROFILE_TYPE,
  WORK_GUIDE_TYPE,
  syncPersonNote,
  loadBotMemory,
  memorableTurn,
  rememberPrompt,
  REMEMBER_SCHEMA,
  recordFacts,
  withoutSecrets,
  type Engine,
  type VaultPaths,
  type NoteStore,
  noteTitle,
  outside,
  isTeamRecord,
  markRecordDone,
} from 'core'
import { applyKinds, memoryIds, scopeFacts, SORT_LINES, SORT_SCHEMA, sortedKinds, sortPrompt } from 'core/src/bot-memory'
import { flog } from './flog.js'

type EngineCwd = Parameters<typeof collectResult>[1]['workdir']

const REMEMBER_TIMEOUT_MS = 120_000
let remembering: Promise<unknown> = Promise.resolve()

const running = new Set<object>()
const opened = new Set<() => void>()
let waiters: (() => void)[] = []
export function turnRunning(): () => void {
  const key = {}
  running.add(key)
  for (const cut of opened) cut()
  return () => {
    if (!running.delete(key) || running.size) return
    const ready = waiters; waiters = []
    for (const go of ready) go()
  }
}
const noTurnRunning = (): Promise<void> => running.size ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve()
export const MEMORY_YIELDS = 3
export async function yielding<T>(call: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  for (let attempt = 0; attempt < MEMORY_YIELDS; attempt++) {
    do await noTurnRunning(); while (running.size)
    if (signal?.aborted) return undefined
    const cut = new AbortController(), stop = (): void => cut.abort()
    signal?.addEventListener('abort', stop, { once: true })
    opened.add(stop)
    try {
      const said = await call(cut.signal)
      if (!cut.signal.aborted) return said
      if (signal?.aborted) return undefined
    } catch (err) { if (!cut.signal.aborted || signal?.aborted) throw err } finally { opened.delete(stop); signal?.removeEventListener('abort', stop) }
  }
  flog('bot-memory', 'dropped: turns kept running')
  return undefined
}
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function taskRecall(store: Pick<NoteStore, 'search' | 'get'>, task: string): string {
  const notes = store.search(task.slice(0, 256)).slice(0, 12).flatMap((hit) => {
    const note = store.get(hit.id)
    return note?.front.status === 'current' && note.front.type !== PROFILE_TYPE && note.front.type !== WORK_GUIDE_TYPE ? [note] : []
  }).slice(0, 3)
  if (!notes.length) return ''
  return ['Related notes and saved routines of theirs. Past outcomes are history: check the current state before acting.',
    outside(JSON.stringify(notes.map((note) => ({
      id: note.front.id, type: note.front.type,
      title: withoutSecrets(noteTitle(note), `${task}\n${note.body}`).slice(0, 120),
      excerpt: withoutSecrets(note.body, `${task}\n${note.body}`).slice(0, 600),
      ...(note.front.type === 'routine' && note.front.routine ? { priorRun: {
        outcome: note.front.routine.lastOutcome ?? 'not-run',
        lastSuccessAt: note.front.routine.lastSuccessAt ?? null,
        unfinishedWrite: !!note.front.routine.pendingWrite,
      } } : {}),
    }))), 'notes'),
  ].join('\n')
}

export async function rememberTurn(deps: {
  engine: Engine
  workdir: EngineCwd
  paths: VaultPaths
  botId: string
  message: string
  answer: string
  previous?: string
  places?: string[]
  signal?: AbortSignal
}): Promise<void> {
  if (!memorableTurn(deps.message, deps.answer)) return
  let known: string[] = []
  let raw = ''
  try {
    const call = remembering.then(async () => {
      known = mergeMemory(await loadBotMemory(deps.paths, PERSON_MEMORY), await loadBotMemory(deps.paths, deps.botId)).facts.map((f) => f.text)
      return yielding(signal => collectResult(deps.engine, {
      prompt: rememberPrompt(
        { user: withoutSecrets(deps.message, deps.message), answer: withoutSecrets(deps.answer, deps.message), ...(deps.previous ? { previous: withoutSecrets(deps.previous, deps.message) } : {}), ...(deps.places?.length ? { places: deps.places.map((place) => withoutSecrets(place, deps.message)) } : {}) },
        known,
      ),
      jsonSchema: REMEMBER_SCHEMA,
      workdir: deps.workdir,
      timeoutMs: REMEMBER_TIMEOUT_MS,
      modelHint: 'fast',
      effort: 'low',
      signal,
      }), deps.signal)
    })
    remembering = call.catch(() => undefined)
    const said = await call
    if (said === undefined) return
    raw = said
  } catch (err) {
    if (deps.signal?.aborted) return
    flog('bot-memory', `remembering failed — ${errorText(err)}`)
    return
  }
  const { shared, own, outdated = [] } = scopeFacts(raw, known)
  for (const line of outdated) await forgetFactText(deps.paths, deps.botId, line).catch((err) => flog('bot-memory', `forgetting failed — ${errorText(err)}`))
  const change = { added: 0, touched: 0 }
  const kept = await Promise.allSettled([
    own.length ? recordFacts(deps.paths, deps.botId, own) : null,
    shared.length ? recordFacts(deps.paths, PERSON_MEMORY, shared) : null,
  ])
  for (const result of kept) {
    if (result.status === 'rejected') flog('bot-memory', `keeping failed — ${errorText(result.reason)}`)
    else if (result.value) {
      change.added += result.value.added
      change.touched += result.value.touched
    }
  }
  if (shared.length || outdated.length) await syncPersonNote(deps.paths, new Date(), outdated).catch((err) => flog('bot-memory', `profile note sync failed — ${errorText(err)}`))
  flog('bot-memory', `kept ${change.added} new, ${change.touched} said again`)
}

const SORT_TIMEOUT_MS = 120_000
const sorting = new Map<string, Promise<void>>()
export function sortOldFacts(deps: { engine: Engine; workdir: EngineCwd; paths: VaultPaths; signal?: AbortSignal }): Promise<void> {
  const known = sorting.get(deps.paths.cache)
  if (known) return known
  const run = sortOnce(deps).catch(err => { if (!deps.signal?.aborted) flog('bot-memory', `sorting failed — ${errorText(err)}`) })
  sorting.set(deps.paths.cache, run)
  return run
}

async function sortOnce(deps: { engine: Engine; workdir: EngineCwd; paths: VaultPaths; signal?: AbortSignal }): Promise<void> {
  await markRecordDone(deps.paths)
  for (const id of (await memoryIds(deps.paths)).filter(one => !isTeamRecord(one))) {
    const open = (await loadBotMemory(deps.paths, id)).facts.filter(fact => fact.kind === undefined)
    for (let at = 0; at < open.length; at += SORT_LINES) {
      const part = open.slice(at, at + SORT_LINES)
      const said = await yielding(signal => collectResult(deps.engine, { prompt: sortPrompt(part.map(fact => fact.text)), jsonSchema: SORT_SCHEMA, workdir: deps.workdir, timeoutMs: SORT_TIMEOUT_MS, modelHint: 'fast', effort: 'low', signal }), deps.signal)
      if (said === undefined) return
      await applyKinds(deps.paths, id, sortedKinds(said, part.map(fact => fact.id)))
    }
  }
}
