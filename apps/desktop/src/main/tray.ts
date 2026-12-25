import { Menu, Tray, nativeImage } from 'electron'
import type { StringKey } from '../renderer/src/i18n.js'

const TIP = { y: 10, foot: 62, r: 28 }
const EYES = [[40, 46], [60, 46]] as const
const MARK_BOX = { cx: 50, cy: 50, size: 84 }

function markAlpha(gx: number, gy: number): number {
  const dx = gx - 50
  const body = Math.hypot(dx, gy - TIP.foot) <= TIP.r || (gy >= TIP.y && gy <= TIP.foot && Math.abs(dx) <= TIP.r * ((gy - TIP.y) / (TIP.foot - TIP.y)) ** 0.5)
  const eye = EYES.some(([x, y]) => ((gx - x) / 6) ** 2 + ((gy - y) / 11) ** 2 <= 1)
  return body && !eye ? 1 : 0
}

function paintGlyph(scale: number): Buffer {
  const darwin = process.platform === 'darwin'
  const shade = darwin ? 0 : 255
  const size = 16 * scale
  const SS = 4
  const buffer = Buffer.alloc(size * size * 4)
  const unit = (size * 0.94) / MARK_BOX.size
  const offX = size / 2 - MARK_BOX.cx * unit
  const offY = size / 2 - MARK_BOX.cy * unit
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let acc = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = x + (sx + 0.5) / SS
          const v = y + (sy + 0.5) / SS
          acc += markAlpha((u - offX) / unit, (v - offY) / unit)
        }
      }
      const i = (y * size + x) * 4
      buffer[i] = shade
      buffer[i + 1] = shade
      buffer[i + 2] = shade
      buffer[i + 3] = Math.round((acc / (SS * SS)) * 255)
    }
  }
  return buffer
}

function trayIcon() {
  const image = nativeImage.createFromBitmap(paintGlyph(1), { width: 16, height: 16 })
  image.addRepresentation({ buffer: paintGlyph(2), width: 32, height: 32, scaleFactor: 2 })
  if (process.platform === 'darwin') image.setTemplateImage(true)
  return image
}

interface TrayActions {
  onOpen(): void
  onVoice(): void
  onQuit(): void
  onInstallUpdate(): void
}

export interface TrayHandle {
  setUpdateReady(version: string | undefined): void
}

export function createTray(actions: TrayActions, say: (key: StringKey, vars?: Record<string, string>) => string): TrayHandle {
  const tray = new Tray(trayIcon())
  let updateReady: string | undefined
  const build = (): void => {
    tray.setToolTip(updateReady ? say('tray.updateTip', { version: updateReady }) : say('tray.tip'))
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: say('voice.open'), accelerator: 'CommandOrControl+Shift+Space', click: actions.onVoice },
        ...(updateReady !== undefined
          ? [
              { label: say('tray.restart', { version: updateReady }), click: actions.onInstallUpdate },
              { type: 'separator' as const },
            ]
          : []),
        { label: say('tray.open'), click: actions.onOpen },
        { type: 'separator' },
        { label: say('tray.quit'), click: actions.onQuit },
      ]),
    )
  }
  build()
  tray.on('click', actions.onOpen)
  return {
    setUpdateReady: (version) => {
      updateReady = version
      build()
    },
  }
}
