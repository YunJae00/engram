import { toastUse, usedApps } from 'core'
import type { AppUseDto } from '../shared/types.js'
import { readActivityRange, setActivityAppsOff } from './activity-watch.js'
import { appPaths } from './app-icons.js'
import { setDesktopAppsOff } from './desktop-access.js'
import { broadcast } from './engine-health.js'
import { readToasts, setToastAppsOff } from './notification-watch.js'
import { loadSettings, onSettingsSaved, updateSettings, type AppSettings } from './settings.js'
import type { VaultContext } from './vault.js'

const WINDOW_MS = 30 * 86_400_000

function applyAppsOff(settings: AppSettings): void {
  setActivityAppsOff(settings.appsOff.map(one => one.app))
  setToastAppsOff(settings.appsOff.map(one => one.app))
  setDesktopAppsOff(settings.appsOff.map(one => one.label))
}

export async function appUse(ctx: VaultContext): Promise<AppUseDto[]> {
  const off = (await loadSettings()).appsOff
  const used = usedApps(await readActivityRange(ctx, Date.now() - WINDOW_MS, Date.now()))
  const notes = toastUse(await readToasts(ctx, Date.now() - WINDOW_MS), await appPaths())
  const shown = new Set(used.map(one => one.app))
  const rows: AppUseDto[] = [
    ...used.map(one => ({ app: one.app, label: one.label, hours: Math.round(one.ms / 360_000) / 10, days: one.days, notes: notes.get(one.app)?.count ?? 0, on: !off.some(kept => kept.app === one.app) })),
    ...[...notes].filter(([app]) => !shown.has(app) && !off.some(kept => kept.app === app)).sort((a, b) => b[1].count - a[1].count)
      .map(([app, note]) => ({ app, label: note.label, hours: 0, days: 0, notes: note.count, on: true })),
  ]
  return [...rows, ...off.filter(kept => !rows.some(one => one.app === kept.app)).map(kept => ({ app: kept.app, label: kept.label, hours: 0, days: 0, notes: 0, on: false }))]
}

export async function setAppUse(app: unknown, label: unknown, on: unknown): Promise<void> {
  if (typeof app !== 'string' || !app.trim() || app.length > 80 || typeof label !== 'string' || label.length > 80 || typeof on !== 'boolean') throw new Error('Invalid app')
  const key = app.trim().toLowerCase()
  const settings = await updateSettings(held => ({ ...held, appsOff: on ? held.appsOff.filter(one => one.app !== key) : [...held.appsOff.filter(one => one.app !== key), { app: key, label: label.trim() || key }] }))
  broadcast({ type: 'settings:changed', settings })
}

export function keepAppsOff(): void {
  void loadSettings().then(applyAppsOff).catch(() => undefined)
  onSettingsSaved(applyAppsOff)
}
