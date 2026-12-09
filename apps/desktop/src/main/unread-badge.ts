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
