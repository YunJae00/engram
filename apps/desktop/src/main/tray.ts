import { Menu, Tray, nativeImage } from 'electron'

const HEAD = { cx: 12, cy: 13.3, r: 8.3, line: 0.85 }
const EYES = [[9.7, 11.9], [14.3, 11.9]] as const
const EYE = 0.95
const STROKES = [
  [10, 15.9, 12, 16.9, 0.7], [12, 16.9, 14, 15.9, 0.7],
  [14.6, 3.4, 16.4, 1.7, 0.75], [16.6, 5.2, 19.6, 3.6, 0.75],
] as const
const MARK_BOX = { cx: 12, cy: 12, size: 22 }

function nearStroke([ax, ay, bx, by, r]: readonly number[], gx: number, gy: number): boolean {
  const dx = bx! - ax!, dy = by! - ay!
  const t = Math.min(1, Math.max(0, ((gx - ax!) * dx + (gy - ay!) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(gx - ax! - t * dx, gy - ay! - t * dy) <= r!
}

function markAlpha(gx: number, gy: number): number {
  if (Math.abs(Math.hypot(gx - HEAD.cx, gy - HEAD.cy) - HEAD.r) <= HEAD.line) return 1
  if (EYES.some(([x, y]) => Math.hypot(gx - x, gy - y) <= EYE)) return 1
  return STROKES.some(stroke => nearStroke(stroke, gx, gy)) ? 1 : 0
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
  onQuickCapture(): void
  onQuit(): void
  onInstallUpdate(): void
}

export interface TrayHandle {
  setUpdateReady(version: string | undefined): void
}

export function createTray(actions: TrayActions): TrayHandle {
  const tray = new Tray(trayIcon())
  let updateReady: string | undefined
  const build = (): void => {
    tray.setToolTip(updateReady ? `Openus — update ${updateReady} ready` : 'Openus')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...(updateReady !== undefined
          ? [
              { label: `⟳ Restart to update (${updateReady})`, click: actions.onInstallUpdate },
              { type: 'separator' as const },
            ]
          : []),
        { label: 'Open Openus', click: actions.onOpen },
        { label: 'New Bot', accelerator: 'CommandOrControl+Shift+Space', click: actions.onQuickCapture },
        { type: 'separator' },
        { label: 'Quit', click: actions.onQuit },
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
