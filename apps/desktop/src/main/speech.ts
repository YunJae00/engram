import { app, ipcMain, systemPreferences, type WebContents } from 'electron'
import { tIn } from '../renderer/src/i18n.js'
import { botChannel } from '../shared/place.js'
import type { EngramEvent, SpeechState } from '../shared/types.js'
import { DesktopHost, type SpeechEvent } from './desktop-host.js'
import { permissionFailure } from './desktop-permission.js'
import { waitForPermission, windowsMicrophone } from './desktop-permission-state.js'
import { flog } from './flog.js'
import { speechModel, speechModelDir } from './speech-model.js'
import { voiceOnset } from './voice-onset.js'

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

export function registerSpeechIpc(to: PersonSays, broadcast: (event: EngramEvent) => void): void {
  const real = speechInput(personSays(to), broadcast)
  const testing = testSpeech()
  const listen = testing ? async () => undefined : real
  let known: Promise<SpeechState> | undefined
  ipcMain.handle('speech:state', () => known ??= testing ? Promise.resolve(testing) : probe())
  let owner: WebContents | undefined
  let asked = 0
  const own = (next: WebContents | undefined): void => {
    if (owner === next) return
    owner?.off('destroyed', gone).off('did-navigate', gone).off('render-process-gone', gone)
    owner = next
    owner?.on('destroyed', gone).on('did-navigate', gone).on('render-process-gone', gone)
  }
  function gone(): void {
    own(undefined)
    listen(null, false).catch(error => flog('speech', error)).finally(() => broadcast({ type: 'speech:listening', room: null }))
  }
  ipcMain.handle('speech:listen', async (event, room: unknown, korean: unknown) => {
    if ((room !== null && typeof room !== 'string') || typeof korean !== 'boolean') throw new Error('Invalid listen request.')
    const ask = ++asked
    own(room === null ? undefined : event.sender)
    let bound: string | null = null
    try {
      await listen(room, korean)
      bound = room
      if (room) known = Promise.resolve('ready')
    } finally {
      if (ask === asked && bound === null) own(undefined)
      broadcast({ type: 'speech:listening', room: bound })
    }
  })
}
