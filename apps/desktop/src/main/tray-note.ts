import { Notification } from 'electron'
import { updateSettings } from './settings.js'

export async function trayNoteOnce(words: () => Promise<{ title: string; body: string }>): Promise<void> {
  if (!Notification.isSupported()) return
  let first = false
  await updateSettings(held => {
    first = !held.trayTold
    return first ? { ...held, trayTold: true } : held
  })
  if (first) new Notification(await words()).show()
}
