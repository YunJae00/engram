import { appendFileSync, readFileSync } from 'node:fs'
import { app } from 'electron'
import type { DeskPort } from './desktop-agent.js'
import { scriptedDesk, type ScriptedApp } from './scripted-desk.js'
import { showWorkPreview } from './work-preview.js'
import { permissionFailure } from './desktop-permission.js'
import { retryOnPermission } from './desktop-permission-retry.js'
import { permissionDenied, permissionStateTool } from './desktop-permission-state.js'
import { desktopImage } from './desktop-image.js'
import { bindDesktopForLane, catalogHost, desktopBinding, desktopWindows } from './desktop-access.js'
import { officeStartRefused } from './office-mac.js'
import { accessLiveDocument, desktopObservation, setDesktopHandoverReset, assertDesktopTurnNotStopped, actOnDesktop, desktopControlStatus, startDesktopControl, openDesktopApp, readControlledDesktop, withDesktopActivity } from './desktop-control.js'
import { DesktopHost } from './desktop-host.js'
import { desktopSequence } from './desktop-sequence.js'
import { quietControlName, quietSnapshot, quietPress, quietScan, quietSet, quietText, quietVerdict } from './desktop-quiet.js'
import { osascript } from './desktop-volume.js'

const nativeDesk: DeskPort = {
  available: () => DesktopHost.available(),
  listApps: () => catalogHost().request('listApps', {}),
  volume: osascript,
  permissionState: (args, context) => permissionStateTool(catalogHost).run(args, context),
  showWorkPreview, permissionFailure, retryOnPermission, permissionDenied, desktopImage, bindDesktopForLane, desktopBinding, desktopWindows, officeStartRefused,
  accessLiveDocument, desktopObservation, setDesktopHandoverReset, assertDesktopTurnNotStopped, actOnDesktop, desktopControlStatus, startDesktopControl, openDesktopApp, readControlledDesktop, withDesktopActivity,
  desktopSequence, quietControlName, quietSnapshot, quietPress, quietScan, quietSet, quietText, quietVerdict,
}

let scripted: DeskPort | undefined
export function appDesk(): DeskPort {
  const file = app.isPackaged ? undefined : process.env['ENGRAM_TEST_DESK']
  if (!file) return nativeDesk
  const log = process.env['ENGRAM_TEST_DESK_LOG']
  return scripted ??= scriptedDesk(JSON.parse(readFileSync(file, 'utf8')) as ScriptedApp[], action => { if (log) appendFileSync(log, `${JSON.stringify({ at: Date.now(), ...action })}\n`) }).desk
}
