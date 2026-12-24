import { app, ipcMain, systemPreferences, type WebContents } from 'electron'
import { tIn } from '../renderer/src/i18n.js'
import { botChannel } from '../shared/place.js'
import type { EngramEvent, SpeechState } from '../shared/types.js'
import { DesktopHost, type SpeechEvent } from './desktop-host.js'
import { permissionFailure } from './desktop-permission.js'
import { waitForPermission, windowsMicrophone } from './desktop-permission-state.js'
import { flog } from './flog.js'
import { speechModel, speechModelDir } from './speech-model.js'
import { voiceOnset, voiceWords } from './voice-onset.js'

const QUIET_MS = 1200
const LONGEST_MS = 30_000
const ESCAPE_ONCE_MS = 300
const MICROPHONE_OFF = 'Allow Openus in System Settings → Privacy & Security → Microphone'
const modelDir = (): string | undefined => process.platform === 'win32' ? speechModelDir() : undefined

async function microphoneOn(host: () => DesktopHost, signal: AbortSignal): Promise<boolean> {
  if (process.platform === 'win32') return windowsMicrophone(host(), signal)
  if (process.platform !== 'darwin') return true
  const status = systemPreferences.getMediaAccessStatus('microphone')
  return status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone'))
}

async function microphone(host: () => DesktopHost, room: string, korean: boolean, signal: AbortSignal): Promise<void> {
  if (await microphoneOn(host, signal)) return
  const lane = botChannel(room), task = tIn(korean ? 'ko' : 'en', 'speech.listen')
  if (await waitForPermission(lane, await permissionFailure(MICROPHONE_OFF, lane, { ask: task }), { task, signal }) !== 'on') throw new Error(MICROPHONE_OFF)
}

export function speechInput(say: (room: string, text: string) => Promise<void>, shown: (event: EngramEvent) => void = () => undefined) {
  let host: DesktopHost | undefined
  let room: string | undefined
  let saying = Promise.resolve()
  let changing = Promise.resolve()
  const route = (to: string, event: SpeechEvent): void => {
    if ('onset' in event) { voiceOnset(to); return }
    if (!event.final && event.text.trim()) voiceWords(to)
    shown({ type: 'speech:heard', room: to, text: event.text, final: event.final })
    const text = event.final ? event.text.trim() : ''
    if (text) saying = saying.then(() => say(to, text)).catch(error => flog('speech', error))
  }
  const heard = (event: SpeechEvent): void => { if (room) route(room, event) }
  if (testSpeech()) Object.assign(globalThis, { __engramSpeech: route })
  let wanted = new AbortController()
  const stop = async (): Promise<void> => {
    if (!host || host.closed) return
    try { await host.request('listen', { do: 'stop' }) }
    catch (error) {
      host.close(error instanceof Error ? error : undefined)
      throw error
    }
  }
  const change = async (next: string | null, korean: boolean, signal: AbortSignal): Promise<void> => {
    if (room !== next) {
      try { await stop() }
      finally { room = undefined }
    }
    if (next === null) return
    const listener = (): DesktopHost => host && !host.closed ? host : host = new DesktopHost(undefined, heard, modelDir())
    await microphone(listener, next, korean, signal)
    if (process.platform === 'win32') await speechModel(signal)
    signal.throwIfAborted()
    const helper = listener()
    room = next
    try { await helper.request('listen', { do: 'start' }, signal) }
    catch (error) {
      try { await stop() }
      finally { room = undefined }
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
  start(room: string, text: string): Promise<unknown>
}

export const personSays = (to: PersonSays) => async (room: string, text: string): Promise<void> => {
  if (to.friendRoom(room)) { await to.friend(room, text); return }
  const channel = botChannel(room)
  if (to.busy(channel) && (await to.say(channel, text)).ok) return
  await to.start(room, text)
}

const testSpeech = (): SpeechState | undefined => {
  const state = app.isPackaged ? undefined : process.env['ENGRAM_TEST_SPEECH']
  return state === 'ready' || state === 'download' || state === 'unavailable' ? state : undefined
}

async function probe(): Promise<SpeechState> {
  if (!DesktopHost.available()) return 'unavailable'
  const host = new DesktopHost(undefined, undefined, modelDir())
  try { return await host.speech() }
  catch { return 'unavailable' }
  finally { host.close() }
}

interface PillHost {
  primary(): Promise<string>
  signedIn(): Promise<boolean>
  korean(): Promise<boolean>
  typed(text: string): void
  stop(channel: string): Promise<void>
  watch(seen: (event: EngramEvent) => void): void
}

export interface PillOpen { room: string | null; ai: boolean }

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
  const say = async (room: string, text: string): Promise<void> => {
    if (pill.room === room) ran = room
    await says(room, text)
  }
  to.watch(event => { if (event.type === 'bot:working' && !event.working && ran !== null && event.channel === botChannel(ran) && !to.busy(event.channel)) ran = null })
  const real = speechInput(say, event => {
    broadcast(event)
    if (event.type === 'speech:heard') session.heard(event.room, event.final)
  })
  let known: Promise<SpeechState> | undefined
  const state = (): Promise<SpeechState> => known ??= testing ? Promise.resolve(testing) : probe()
  ipcMain.handle('speech:state', state)
  let owner: WebContents | undefined
  const own = (next: WebContents | undefined): void => {
    if (owner === next) return
    owner?.off('destroyed', gone).off('did-navigate', gone).off('render-process-gone', gone)
    owner = next
    owner?.on('destroyed', gone).on('did-navigate', gone).on('render-process-gone', gone)
  }
  const session = listeningSession(testing ? async () => undefined : real, (now, latest) => {
    if (latest && (!now || now.pill)) own(undefined)
    broadcast({ type: 'speech:listening', room: now?.room ?? null, ...(now?.pill ? { pill: true as const } : {}) })
  }, room => to.busy(botChannel(room)))
  function gone(): void {
    own(undefined)
    session.end()
  }
  ipcMain.handle('speech:listen', async (event, room: unknown, korean: unknown) => {
    if ((room !== null && typeof room !== 'string') || typeof korean !== 'boolean') throw new Error('Invalid listen request.')
    own(room === null ? undefined : event.sender)
    await session.change(room === null ? null : { room, pill: false }, korean)
    if (room) known = Promise.resolve('ready')
  })
  let pill: PillOpen = { room: null, ai: true }
  const show = (next: PillOpen): void => { pill = next; broadcast({ type: 'pill:open', ...next }) }
  const voice: Voice = {
    async open() {
      const [room, ai] = await Promise.all([to.primary(), to.signedIn()])
      show({ room, ai })
      if (!ai || await state() === 'unavailable') return
      own(undefined)
      await session.change({ room, pill: true }, await to.korean())
    },
    close() {
      if (session.target()?.pill) session.end()
      show({ room: null, ai: true })
    },
    held: () => pill.room !== null && (session.now()?.pill === true || to.busy(botChannel(pill.room))),
    async say(text) {
      const room = pill.room
      if (typeof text !== 'string' || !text.trim() || room === null) throw new Error('Enter a message.')
      to.typed(text)
      if (!await to.signedIn()) { show({ room, ai: false }); return false }
      session.heard(room, false)
      await say(room, text.trim())
      return true
    },
    stopped(channel) {
      const on = session.now()
      if (on?.pill && (channel === undefined || channel === botChannel(on.room))) session.end()
    },
    escape() {
      const room = pill.room ?? ran, now = performance.now()
      if (room === null || !to.busy(botChannel(room))) { ran = null; return true }
      if (now - escaped >= ESCAPE_ONCE_MS) void to.stop(botChannel(room)).catch(error => flog('speech', error))
      escaped = now
      return false
    },
  }
  ipcMain.handle('pill:state', () => ({ ...pill, listening: session.now()?.pill === true }))
  ipcMain.handle('pill:say', (_event, text: unknown) => voice.say(text))
  return voice
}
