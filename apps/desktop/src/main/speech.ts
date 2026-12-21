import { app, ipcMain, systemPreferences } from 'electron'
import { tIn } from '../renderer/src/i18n.js'
import { botChannel } from '../shared/place.js'
import type { EngramEvent } from '../shared/types.js'
import { DesktopHost, type SpeechEvent } from './desktop-host.js'
import { permissionFailure } from './desktop-permission.js'
import { waitForPermission } from './desktop-permission-state.js'
import { voiceOnset } from './voice-onset.js'

const MICROPHONE_OFF = 'Allow Openus in System Settings → Privacy & Security → Microphone'

async function microphone(room: string, korean: boolean): Promise<void> {
  if (process.platform !== 'darwin') return
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted' || (status === 'not-determined' && await systemPreferences.askForMediaAccess('microphone'))) return
  const lane = botChannel(room), task = tIn(korean ? 'ko' : 'en', 'speech.listen')
  if (await waitForPermission(lane, await permissionFailure(MICROPHONE_OFF, lane, { ask: task }), { task }) !== 'on') throw new Error(MICROPHONE_OFF)
}

export function speechInput(broadcast: (event: EngramEvent) => void) {
  let host: DesktopHost | undefined
  let room: string | undefined
  const route = (to: string, event: SpeechEvent): void => {
    if ('onset' in event) voiceOnset(to)
    else broadcast({ type: 'speech', room: to, final: event.final, text: event.text })
  }
  const heard = (event: SpeechEvent): void => { if (room) route(room, event) }
  if (!app.isPackaged && process.env['ENGRAM_TEST_SPEECH'] === '1') Object.assign(globalThis, { __engramSpeech: route })
  return async (next: string | null, korean: boolean): Promise<void> => {
    if (next === null) {
      try { if (host && !host.closed) await host.request('listen', { do: 'stop' }) }
      finally { room = undefined }
      return
    }
    await microphone(next, korean)
    if (!host || host.closed) host = new DesktopHost(undefined, heard)
    room = next
    try { await host.request('listen', { do: 'start' }) }
    catch (error) { room = undefined; throw error }
  }
}

export function registerSpeechIpc(broadcast: (event: EngramEvent) => void): void {
  const listen = speechInput(broadcast)
  ipcMain.handle('speech:listen', (_e, room: unknown, korean: unknown) => {
    if ((room !== null && typeof room !== 'string') || typeof korean !== 'boolean') throw new Error('Invalid listen request.')
    return listen(room, korean)
  })
}
