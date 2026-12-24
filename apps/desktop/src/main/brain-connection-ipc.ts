import { ipcMain } from 'electron'
import { engineBackoff } from 'core'
import type { BrainConnectionInput, BrainConnectionProvider, ConnectionCode, ConnectionTarget } from '../shared/types.js'
import { brainConnectionDto, clearBrainConnection, ConnectionError, loadBrainConnections, setBrainConnection, testBrainConnection } from './brain-connections.js'
import { flog } from './flog.js'
import { desktopOwner } from './desktop-access.js'
import { broadcast, markEngineOk } from './engine-health.js'
import { updateSettings } from './settings.js'

export function registerConnectionIpc(changed: (provider: BrainConnectionProvider) => Promise<void>): void {
  const targetOf = (value: unknown): ConnectionTarget => {
    if (value !== 'claude' && value !== 'codex' && value !== 'hands') throw new Error('Unknown brain.')
    return value
  }
  const inputOf = (input: unknown): BrainConnectionInput => {
    if (!input || typeof input !== 'object') throw new ConnectionError('address', 'Enter the address, the key and the model.')
    return input as BrainConnectionInput
  }
  const coded = async <T>(work: () => Promise<T>): Promise<T | { error: ConnectionCode }> => {
    try { return await work() }
    catch (error) {
      flog('connections', error)
      return { error: error instanceof ConnectionError ? error.code : 'failed' }
    }
  }
  const handle = (name: string, action: (...args: never[]) => unknown) => ipcMain.handle(name, (event, ...args) => {
    if (event.sender !== desktopOwner()?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Connection settings require the main window.')
    return action(...args as never[])
  })
  handle('brain:connectionGet', async (provider: unknown) => { await loadBrainConnections(); return brainConnectionDto(targetOf(provider)) })
  handle('brain:connectionSet', async (provider: unknown, input: unknown) => {
    const chosen = targetOf(provider)
    return coded(async () => {
      const result = await setBrainConnection(chosen, inputOf(input))
      if (chosen === 'hands') return result
      const settings = await updateSettings(current => ({ ...current, [chosen === 'claude' ? 'claudeModel' : 'codexModel']: result.model, aiSelections: Object.fromEntries(Object.entries(current.aiSelections).map(([scope, selection]) => [scope, selection.engine === chosen ? { ...selection, model: result.model } : selection])) }))
      engineBackoff.noteOk()
      markEngineOk(chosen)
      broadcast({ type: 'settings:changed', settings })
      await changed(chosen)
      return result
    })
  })
  handle('brain:connectionTest', async (provider: unknown, input: unknown) => {
    const chosen = targetOf(provider)
    return coded(async () => { const code = await testBrainConnection(chosen, inputOf(input)); return code ? { error: code } : { ok: true as const } })
  })
  handle('brain:connectionClear', async (provider: unknown) => { const chosen = targetOf(provider); await clearBrainConnection(chosen); if (chosen !== 'hands') await changed(chosen) })
}
