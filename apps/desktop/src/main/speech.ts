import { app, ipcMain, systemPreferences, type WebContents } from 'electron'
import { join } from 'node:path'
import { tIn } from '../renderer/src/i18n.js'
import { botChannel } from '../shared/place.js'
import type { EngramEvent, SpeechCause, SpeechState } from '../shared/types.js'
import { setupMissing, type SetupItem, type SetupPermission } from '../shared/voice-setup.js'
import { desktopFailure } from './desktop-failure.js'
import { DesktopHost, type SpeechEvent } from './desktop-host.js'
import { permissionFailure } from './desktop-permission.js'
import { onPermissionCard, permissionAsked, permissionsOff, waitForPermission, windowsMicrophone } from './desktop-permission-state.js'
import { flog } from './flog.js'
import { speechModel, speechModelDir } from './speech-model.js'
import { walkFolder } from './user-data.js'
import { voiceOnset, voiceWords } from './voice-onset.js'

const QUIET_MS = 1200
const LONGEST_MS = 30_000
const ESCAPE_ONCE_MS = 300
const MICROPHONE_OFF = 'Allow Openus in System Settings → Privacy & Security → Microphone'
const UNAVAILABLE = 'speech_unavailable'
const modelDir = (): string | undefined => process.platform === 'win32' ? speechModelDir() : undefined

async function microphoneOn(host: () => DesktopHost, signal: AbortSignal): Promise<boolean> {
  if (process.platform === 'win32') return windowsMicrophone(host(), signal)
  if (process.platform !== 'darwin') return true
  const status = systemPreferences.getMediaAccessStatus('microphone')
  return status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone'))
}

export interface Ears {
  microphone(signal: AbortSignal): Promise<boolean>
  fetch(korean: boolean, signal: AbortSignal): Promise<void>
  start(korean: boolean, signal: AbortSignal, clips?: string): Promise<void>
  stop(): Promise<void>
}

const spoken = (korean: boolean): 'ko' | 'en' => korean ? 'ko' : 'en'

function helperEars(heard: (event: SpeechEvent) => void): Ears {
  let host: DesktopHost | undefined
  const listener = (): DesktopHost => host && !host.closed ? host : host = new DesktopHost(undefined, heard, modelDir())
  return {
    microphone: signal => microphoneOn(listener, signal),
    async fetch(korean, signal) {
      if (process.platform === 'win32') await speechModel(signal, asset => heard({ asset }))
      else if (process.platform === 'darwin') await listener().request('speechAsset', { language: spoken(korean) }, signal)
    },
    async start(korean, signal, clips) { await listener().request('listen', { do: 'start', language: spoken(korean), ...clips ? { clips } : {} }, signal) },
    async stop() {
      if (!host || host.closed) return
      try { await host.request('listen', { do: 'stop' }) }
      catch (error) {
        host.close(error instanceof Error ? error : undefined)
        throw error
      }
    },
  }
}

function scriptedEars(state: SpeechState, heard: (event: SpeechEvent) => void): Ears {
  let fetched = state !== 'download'
  return {
    microphone: async () => !(await permissionsOff()).includes('microphone'),
    fetch: (_korean, signal) => fetched ? Promise.resolve() : new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      Object.assign(globalThis, { __engramSpeechFetch: (asset: number) => { heard({ asset }); if (asset >= 1) { fetched = true; resolve() } } })
    }),
    start: async () => undefined,
    stop: async () => undefined,
  }
}

const walkClips = (): string | undefined => {
  const walk = walkFolder(app.getPath('appData'), process.env['ENGRAM_USERDATA'])
  return walk && join(walk, 'speech')
}

export function speechInput(say: (room: string, text: string) => Promise<void>, shown: (event: EngramEvent) => void = () => undefined, ears: (heard: (event: SpeechEvent) => void) => Ears = helperEars) {
  let room: string | undefined
  let fetching: string | undefined
  let percent: number | null = null
  let saying = Promise.resolve()
  let changing = Promise.resolve()
  const fetched = (next: number | null): void => {
    if (next === percent) return
    percent = next
    shown({ type: 'speech:fetch', percent })
  }
  const route = (to: string, event: Exclude<SpeechEvent, { asset: number }>): void => {
    if ('onset' in event) { voiceOnset(to); return }
    if (!event.final && event.text.trim()) voiceWords(to)
    shown({ type: 'speech:heard', room: to, text: event.text, final: event.final })
    const text = event.final ? event.text.trim() : ''
    if (text) saying = saying.then(() => say(to, text)).catch(error => flog('speech', error))
  }
  const heard = (event: SpeechEvent): void => {
    if ('asset' in event) { if (fetching !== undefined) fetched(Math.min(100, Math.max(0, Math.floor(event.asset * 100)))); return }
    if (room) route(room, event)
  }
  if (testSpeech()) Object.assign(globalThis, { __engramSpeech: route })
  const helper = ears(heard)
  let wanted = new AbortController()
  const change = async (next: string | null, korean: boolean, signal: AbortSignal): Promise<void> => {
    if (room !== next) {
      try { await helper.stop() }
      finally { room = undefined }
    }
    if (next === null) return
    let cause: SpeechCause = 'microphone'
    try {
      const clips = walkClips()
      if (!clips && !await helper.microphone(signal)) {
        const lane = botChannel(next), task = tIn(spoken(korean), 'speech.listen')
        if (await waitForPermission(lane, await permissionFailure(MICROPHONE_OFF, lane, { ask: task }), { task, signal }) !== 'on') throw new Error(MICROPHONE_OFF)
      }
      cause = 'download'
      fetching = next
      try { await helper.fetch(korean, signal) }
      finally { fetching = undefined; fetched(null) }
      signal.throwIfAborted()
      cause = 'failed'
      room = next
      try { await helper.start(korean, signal, clips) }
      catch (error) {
        try { await helper.stop() }
        finally { room = undefined }
        throw error
      }
    } catch (error) {
      if (!signal.aborted) {
        flog('speech', error)
        const said = error instanceof Error ? error.message : String(error)
        shown({ type: 'speech:failed', room: next, cause: cause !== 'failed' ? cause : said.startsWith(UNAVAILABLE) ? 'unavailable' : desktopFailure(error).error === 'microphone_denied' ? 'microphone' : 'failed' })
      }
      throw error
    }
  }
  return (next: string | null, korean: boolean): Promise<void> => {
    if (next === null) { wanted.abort(); wanted = new AbortController() }
    const signal = wanted.signal
    const changed = changing.then(() => change(next, korean, signal))
    changing = changed.catch(() => undefined)
    return changed
  }
}

interface Listening { room: string; pill: boolean }

export function listeningSession(listen: (room: string | null, korean: boolean) => Promise<void>, told: (now: Listening | null, latest: boolean) => void, working: (room: string) => boolean) {
  let on: Listening | null = null
  let target: Listening | null = null
  let asked = 0
  let quiet: ReturnType<typeof setTimeout> | undefined
  let longest: ReturnType<typeof setTimeout> | undefined
  const end = (): void => { void change(null, false).catch(error => flog('speech', error)) }
  const idle = (): void => {
    clearTimeout(longest)
    longest = setTimeout(() => { if (on?.pill && working(on.room)) idle(); else end() }, LONGEST_MS)
  }
  async function change(next: Listening | null, korean: boolean): Promise<void> {
    const ask = ++asked
    clearTimeout(quiet)
    clearTimeout(longest)
    on = null
    target = next
    let bound: Listening | null = null
    try {
      await listen(next?.room ?? null, korean)
      bound = next
    } finally {
      if (ask === asked) target = bound
      if (ask === asked && (on = bound)) idle()
      told(bound, ask === asked)
    }
  }
  const heard = (room: string, final: boolean): void => {
    if (on?.room !== room) return
    if (on.pill) { idle(); return }
    clearTimeout(quiet)
    if (final) quiet = setTimeout(end, QUIET_MS)
  }
  return { change, heard, end, now: () => on, target: () => target }
}

interface PersonSays {
  friendRoom(room: string): boolean
  friend(room: string, text: string): Promise<unknown>
  busy(channel: string): boolean
  say(channel: string, text: string): Promise<{ ok: boolean }>
  start(room: string, text: string, pill: boolean): Promise<unknown>
}

export const personSays = (to: PersonSays) => async (room: string, text: string, pill = false): Promise<void> => {
  if (to.friendRoom(room)) { await to.friend(room, text); return }
  const channel = botChannel(room)
  if (to.busy(channel) && (await to.say(channel, text)).ok) return
  await to.start(room, text, pill)
}

const testSpeech = (): SpeechState | undefined => {
  const state = app.isPackaged ? undefined : process.env['ENGRAM_TEST_SPEECH']
  return state === 'ready' || state === 'download' || state === 'unavailable' ? state : undefined
}

async function probe(language: 'ko' | 'en'): Promise<SpeechState> {
  if (!DesktopHost.available()) return 'unavailable'
  const host = new DesktopHost(undefined, undefined, modelDir())
  try {
    const ready = await host.speech()
    if (ready === 'unavailable' || process.platform !== 'darwin') return ready
    return (await host.request<{ state: SpeechState }>('speechAsset', { language, install: false })).state
  }
  catch { return 'unavailable' }
  finally { host.close() }
}

interface PillHost {
  primary(): Promise<string>
  signedIn(): Promise<boolean>
  korean(): Promise<boolean>
  system(): number
  typed(text: string): void
  stop(channel: string): Promise<void>
  watch(seen: (event: EngramEvent) => void): void
}

export interface Voice {
  open(): Promise<void>
  close(): void
  held(): boolean
  say(text: unknown): Promise<boolean>
  stopped(channel?: string): void
  escape(): boolean
}

export function registerSpeechIpc(to: PersonSays & PillHost, broadcast: (event: EngramEvent) => void): Voice {
  const testing = testSpeech()
  const says = personSays(to)
  let ran: string | null = null
  let escaped = -ESCAPE_ONCE_MS
  let room: string | null = null
  let fetched: number | null = null
  const say = async (where: string, text: string, pill: boolean): Promise<void> => {
    if (room === where) ran = where
    await says(where, text, pill)
  }
  to.watch(event => { if (event.type === 'bot:working' && !event.working && ran !== null && event.channel === botChannel(ran) && !to.busy(event.channel)) ran = null })
  const known = new Map<string, Promise<SpeechState>>()
  const state = async (): Promise<SpeechState> => {
    const language = spoken(await to.korean())
    let now = known.get(language)
    if (!now) known.set(language, now = testing ? Promise.resolve(testing) : probe(language))
    return now
  }
  const missing = async (off: readonly SetupPermission[]): Promise<SetupItem[]> => setupMissing({
    mac: process.platform === 'darwin', ai: await to.signedIn(), helper: DesktopHost.available(), systemMajor: to.system(),
    speech: await state(), fetched, off,
  })
  const pillSetup = async (): Promise<SetupItem | null> => {
    const asked = room === null ? undefined : permissionAsked(botChannel(room))
    return (await missing(asked ? [asked] : []))[0] ?? null
  }
  let telling = Promise.resolve()
  const tell = (): Promise<void> => telling = telling.then(async () => { if (room !== null) broadcast({ type: 'pill:setup', item: await pillSetup() }) }).catch(error => flog('speech', error))
  onPermissionCard(lane => { if (room !== null && lane === botChannel(room)) void tell() })
  const real = speechInput((where, text) => { const on = session.now(); return say(where, text, on?.pill === true && on.room === where) }, event => {
    if (event.type === 'speech:failed') { const target = session.target(); broadcast(target?.pill && target.room === event.room ? { ...event, pill: true } : event); return }
    broadcast(event)
    if (event.type === 'speech:heard') session.heard(event.room, event.final)
    if (event.type === 'speech:fetch') { fetched = event.percent; void tell() }
  }, testing ? heard => scriptedEars(testing, heard) : undefined)
  ipcMain.handle('speech:state', state)
  ipcMain.handle('setup:missing', async () => missing(await permissionsOff()))
  let owner: WebContents | undefined
  const own = (next: WebContents | undefined): void => {
    if (owner === next) return
    owner?.off('destroyed', gone).off('did-navigate', gone).off('render-process-gone', gone)
    owner = next
    owner?.on('destroyed', gone).on('did-navigate', gone).on('render-process-gone', gone)
  }
  const session = listeningSession(async (next, korean) => {
    await real(next, korean)
    if (next !== null) { known.set(spoken(korean), Promise.resolve('ready')); void tell() }
  }, (now, latest) => {
    if (latest && (!now || now.pill)) own(undefined)
    broadcast({ type: 'speech:listening', room: now?.room ?? null, ...(now?.pill ? { pill: true as const } : {}) })
  }, where => to.busy(botChannel(where)))
  function gone(): void {
    own(undefined)
    session.end()
  }
  ipcMain.handle('speech:listen', async (event, where: unknown, korean: unknown) => {
    if ((where !== null && typeof where !== 'string') || typeof korean !== 'boolean') throw new Error('Invalid listen request.')
    own(where === null ? undefined : event.sender)
    await session.change(where === null ? null : { room: where, pill: false }, korean)
  })
  const show = (next: string | null): void => { room = next; broadcast({ type: 'pill:open', room }) }
  const voice: Voice = {
    async open() {
      const primary = await to.primary()
      show(primary)
      await tell()
      if (!await to.signedIn() || await state() === 'unavailable') return
      own(undefined)
      await session.change({ room: primary, pill: true }, await to.korean())
    },
    close() {
      if (session.target()?.pill) session.end()
      show(null)
    },
    held: () => room !== null && (session.target()?.pill === true || to.busy(botChannel(room))),
    async say(text) {
      const here = room
      if (typeof text !== 'string' || !text.trim() || here === null) throw new Error('Enter a message.')
      to.typed(text)
      if (!await to.signedIn()) { await tell(); return false }
      session.heard(here, false)
      await say(here, text.trim(), true)
      return true
    },
    stopped(channel) {
      const on = session.now()
      if (on?.pill && (channel === undefined || channel === botChannel(on.room))) session.end()
    },
    escape() {
      const here = room ?? ran, now = performance.now()
      if (here === null || !to.busy(botChannel(here))) { ran = null; return true }
      if (now - escaped >= ESCAPE_ONCE_MS) void to.stop(botChannel(here)).catch(error => flog('speech', error))
      escaped = now
      return false
    },
  }
  ipcMain.handle('pill:state', async () => { const setup = await pillSetup(); return { room, listening: session.now()?.pill === true, setup } })
  ipcMain.handle('pill:say', (_event, text: unknown) => voice.say(text))
  return voice
}
