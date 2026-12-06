import { screen } from 'electron'
import type { OfficeOp } from 'core'
import type { OfficePort } from './office-live.js'
import { officeWorkPreview, showWorkPreview } from './work-preview.js'
import { bindDesktopForLane } from './desktop-access.js'
import { assertDesktopTurnNotStopped } from './desktop-control.js'
import { officeApps, officeRequest, officeSupported } from './office-host.js'
import { applicationWork, clearApplicationWork } from './application-work.js'

async function officeRun(op: OfficeOp, args: Record<string, unknown>, signal?: AbortSignal, assertActive?: () => void, activity?: (window: string, name: string) => Promise<void>): Promise<unknown> {
  assertActive?.()
  const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = Math.min(1100, work.width * 0.82), height = Math.min(800, work.height * 0.82)
  const compact = { x: (work.x + (work.width - width) / 2) * 0.75, y: (work.y + (work.height - height) / 2) * 0.75, width: width * 0.75, height: height * 0.75 }
  return officeRequest(op, { ...args, compact }, signal, assertActive, activity)
}

export async function showOfficePreview(lane: string, op: OfficeOp, window?: string): Promise<void> {
  const app = op.startsWith('outlook.') ? 'Outlook' : op.startsWith('excel.') ? 'Excel' : op.startsWith('word.') ? 'Word' : 'PowerPoint'
  const wholeApp = op.startsWith('outlook.') || op === 'excel.workbooks'
  if (!wholeApp && window === undefined) return
  try { showWorkPreview(await bindDesktopForLane(lane, { app: window ? `window:${window}:0` : app })) }
  catch {}
}

export const appOffice: OfficePort = {
  apps: () => officeSupported() ? officeApps() : null,
  run: async (lane, op, args, signal) => {
    signal?.throwIfAborted()
    assertDesktopTurnNotStopped(lane)
    const finish = officeWorkPreview(lane, op)
    try {
      const wholeApp = op.startsWith('outlook.') || op === 'excel.workbooks'
      if (wholeApp || process.platform === 'win32') await showOfficePreview(lane, op, wholeApp ? undefined : '')
      signal?.throwIfAborted()
      assertDesktopTurnNotStopped(lane)
      if (wholeApp) {
        clearApplicationWork(lane)
        return await officeRun(op, args, signal, () => assertDesktopTurnNotStopped(lane))
      }
      const work = applicationWork(lane, signal)
      try { return await officeRun(op, args, work.signal, () => assertDesktopTurnNotStopped(lane), process.platform === 'win32' ? undefined : async (window, name) => { await work.show(window, name); await showOfficePreview(lane, op, window) }) }
      catch (error) { clearApplicationWork(lane); throw error }
    } finally { finish() }
  },
}
