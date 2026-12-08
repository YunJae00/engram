import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { desktopOwner } from './desktop-access.js'
import { claudeAccountUsage } from './dev-claude.js'
import { devAccountUsage } from './dev-catalog.js'

export function registerDevIpc(): void {
  ipcMain.handle('devUsage', (event: IpcMainInvokeEvent, provider: unknown, profile?: string) => {
    if (event.sender !== desktopOwner()?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Development actions are only available from the main window.')
    if (provider !== 'claude' && provider !== 'codex') throw new Error('Unknown provider.')
    const cwd = app.getPath('userData')
    return provider === 'claude' ? claudeAccountUsage(cwd, profile) : devAccountUsage(cwd, profile)
  })
}
