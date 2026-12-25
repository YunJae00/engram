import type { ListRows } from 'core'

export interface BadgeHost { setCount(total: number): void; flash(): void; focused(): boolean }

export const unreadTotal = (list: ListRows): number => list.people.reduce((sum, section) => sum + section.rows.reduce((count, row) => count + row.unread, 0), 0)

export function unreadBadge(host: BadgeHost): (list: ListRows) => void {
  let shown = 0
  return list => {
    const total = unreadTotal(list)
    if (total === shown) return
    host.setCount(total)
    if (total > shown && !host.focused()) host.flash()
    shown = total
  }
}

let show: (list: ListRows) => void = () => undefined
export const setBadgeHost = (host: BadgeHost): void => { show = unreadBadge(host) }
export const showUnread = (list: ListRows): ListRows => { show(list); return list }

export const BADGE_SIZE = 32
const GLYPHS: Readonly<Record<string, string>> = { 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111', '+': '000010111010000' }

export const badgeLabel = (total: number): string => total > 9 ? '9+' : String(total)

export function badgeBitmap(label: string): Buffer {
  const pixels = Buffer.alloc(BADGE_SIZE * BADGE_SIZE * 4), half = BADGE_SIZE / 2
  const columns = label.length * 4 - 1, scale = Math.min(4, Math.floor(24 / columns)), left = (BADGE_SIZE - columns * scale) / 2, top = (BADGE_SIZE - 5 * scale) / 2
  for (let y = 0; y < BADGE_SIZE; y++) for (let x = 0; x < BADGE_SIZE; x++) {
    if (Math.hypot(x + 0.5 - half, y + 0.5 - half) > half) continue
    const column = Math.floor((x - left) / scale), row = Math.floor((y - top) / scale)
    const lit = row >= 0 && row < 5 && column >= 0 && column < columns && column % 4 < 3 && GLYPHS[label[Math.floor(column / 4)]!]?.[row * 3 + column % 4] === '1'
    pixels.set(lit ? [255, 255, 255, 255] : [77, 72, 229, 255], (y * BADGE_SIZE + x) * 4)
  }
  return pixels
}

export interface OverlayWindow<Image> { setOverlayIcon(image: Image | null, description: string): void }

export function taskbarBadge<Image>(win: OverlayWindow<Image> | null | undefined, total: number, image: (pixels: Buffer) => Image, describe: (count: string) => string): void {
  if (total > 0) win?.setOverlayIcon(image(badgeBitmap(badgeLabel(total))), describe(String(total)))
  else win?.setOverlayIcon(null, '')
}
