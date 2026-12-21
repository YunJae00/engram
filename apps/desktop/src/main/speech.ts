import { app, ipcMain, systemPreferences } from 'electron'
import { tIn } from '../renderer/src/i18n.js'
import { botChannel } from '../shared/place.js'
import { DesktopHost, type SpeechEvent } from './desktop-host.js'
import { permissionFailure } from './desktop-permission.js'
import { waitForPermission } from './desktop-permission-state.js'
import { flog } from './flog.js'
import { voiceOnset } from './voice-onset.js'

const MICROPHONE_OFF = 'Allow Openus in System Settings → Privacy & Security → Microphone'

async function microphone(room: string, korean: boolean, signal: AbortSignal): Promise<void> {
  if (process.platform !== 'darwin') return
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone'))) return
  const lane = botChannel(room), task = tIn(korean ? 'ko' : 'en', 'speech.listen')
  if (await waitForPermission(lane, await permissionFailure(MICROPHONE_OFF, lane, { ask: task }), { task, signal }) !== 'on') throw new Error(MICROPHONE_OFF)
}

export function speechInput(say: (room: string, text: string) => Promise<void>) {
  let host: DesktopHost | undefined
  let room: string | undefined
  let saying = Promise.resolve()
  let changing = Promise.resolve()
  const route = (to: string, event: SpeechEvent): void => {
    if ('onset' in event) { voiceOnset(to); return }
    const text = event.final ? event.text.trim() : ''
    if (text) saying = saying.then(() => say(to, text)).catch(error => flog('speech', error))
  }
  const heard = (event: SpeechEvent): void => { if (room) route(room, event) }
  if (!app.isPackaged && process.env['ENGRAM_TEST_SPEECH'] === '1') Object.assign(globalThis, { __engramSpeech: route })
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
    await microphone(next, korean, signal)
    signal.throwIfAborted()
    if (!host || host.closed) host = new DesktopHost(undefined, heard)
    room = next
    try { await host.request('listen', { do: 'start' }, signal) }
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

export function registerSpeechIpc(say: (room: string, text: string) => Promise<void>): void {
  const listen = speechInput(say)
  ipcMain.handle('speech:listen', (_e, room: unknown, korean: unknown) => {
    if ((room !== null && typeof room !== 'string') || typeof korean !== 'boolean') throw new Error('Invalid listen request.')
    return listen(room, korean)
  })
}
