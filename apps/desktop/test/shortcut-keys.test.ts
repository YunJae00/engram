import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

it.each([
  ['darwin', ['⇧', '⌘'], '⇧⌘P'],
  ['win32', ['Ctrl', 'Shift'], 'Ctrl+Shift+P'],
])('on %s shortcuts are written the way that system writes them', async (platform, mods, palette) => {
  vi.resetModules()
  vi.stubGlobal('window', { engram: { platform, onEvent: () => () => undefined, settingsGet: async () => ({ uiLanguage: 'ko' }) } })
  const { SHORTCUT_MODS, tIn } = await import('../src/renderer/src/i18n.js')
  expect(SHORTCUT_MODS).toEqual(mods)
  for (const lang of ['ko', 'en'] as const) expect(tIn(lang, 'toast.noTeam')).toContain(palette)
})
