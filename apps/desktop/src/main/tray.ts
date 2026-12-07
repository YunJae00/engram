import { Menu, Tray, nativeImage } from 'electron'

const BACK = { x: 1, y: 2, w: 14, h: 11, r: 4.5, tail: [3, 10, 2, 17, 8, 12.5] }
const FRONT = { x: 8, y: 8.5, w: 15, h: 11.5, r: 4.5, tail: [20, 17, 22, 22.5, 15.5, 19.5] }
const GAP = 1.6
const MARK_BOX = { cx: 12, cy: 12, size: 22 }

type Bubble = typeof BACK

function inBox({ x, y, w, h, r }: Bubble, gx: number, gy: number, grow: number): boolean {
  const dx = Math.max(Math.abs(gx - x - w / 2) - w / 2 + r, 0), dy = Math.max(Math.abs(gy - y - h / 2) - h / 2 + r, 0)
  return Math.abs(gx - x - w / 2) <= w / 2 + grow && Math.abs(gy - y - h / 2) <= h / 2 + grow && dx * dx + dy * dy <= (r + grow) ** 2
}

function inTail([ax, ay, bx, by, cx, cy]: number[], gx: number, gy: number): boolean {
  const side = (px: number, py: number, qx: number, qy: number) => (qx - px) * (gy - py) - (qy - py) * (gx - px)
  const one = side(ax!, ay!, bx!, by!), two = side(bx!, by!, cx!, cy!), three = side(cx!, cy!, ax!, ay!)
  return (one >= 0 && two >= 0 && three >= 0) || (one <= 0 && two <= 0 && three <= 0)
}

const inBubble = (bubble: Bubble, gx: number, gy: number, grow = 0): boolean => inBox(bubble, gx, gy, grow) || inTail(bubble.tail, gx, gy)

function markAlpha(gx: number, gy: number): number {
  if (inBubble(FRONT, gx, gy)) return 1
  return inBubble(BACK, gx, gy) && !inBubble(FRONT, gx, gy, GAP) ? 1 : 0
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
