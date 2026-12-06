import type { DeskPort } from './desktop-agent.js'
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

export const appDesk: DeskPort = {
  available: () => DesktopHost.available(),
  listApps: () => catalogHost().request('listApps', {}),
  volume: osascript,
  permissionState: (args, context) => permissionStateTool(catalogHost).run(args, context),
  showWorkPreview, permissionFailure, retryOnPermission, permissionDenied, desktopImage, bindDesktopForLane, desktopBinding, desktopWindows, officeStartRefused,
  accessLiveDocument, desktopObservation, setDesktopHandoverReset, assertDesktopTurnNotStopped, actOnDesktop, desktopControlStatus, startDesktopControl, openDesktopApp, readControlledDesktop, withDesktopActivity,
  desktopSequence, quietControlName, quietSnapshot, quietPress, quietScan, quietSet, quietText, quietVerdict,
}
