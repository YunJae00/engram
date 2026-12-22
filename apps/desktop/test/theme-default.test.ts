import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.root } }))
import { loadSettings } from '../src/main/settings.js'
import { DEFAULT_THEME, firstTheme, themeQuery } from '../src/shared/theme.js'

async function freshRoot(name: string): Promise<string> {
  await mkdir(resolve('tmp'), { recursive: true })
  fixture.root = await mkdtemp(resolve(`tmp/${name}-`))
  return fixture.root
}

it('a fresh install follows the OS theme', async () => {
  expect(DEFAULT_THEME).toBe('system')
  await freshRoot('theme-fresh')
  expect((await loadSettings()).theme).toBe('system')
})

it('falls back to the OS theme for an unreadable choice and keeps a saved one', async () => {
  const root = await freshRoot('theme-saved')
  await writeFile(resolve(root, 'settings.json'), JSON.stringify({ theme: 'sepia' }))
  expect((await loadSettings()).theme).toBe('system')
  await writeFile(resolve(root, 'settings.json'), JSON.stringify({ theme: 'light' }))
  expect((await loadSettings()).theme).toBe('light')
})

it('a window is told its theme when it loads and paints it first', async () => {
  for (const dark of [true, false]) expect(firstTheme(`?${new URLSearchParams(themeQuery(dark))}`)).toBe(dark ? 'dark' : 'light')
  expect(firstTheme('')).toBe('light')
  const source = (file: string) => readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const load = /async function loadRenderer[\s\S]*?\n}/.exec(await source('main/index.ts'))![0]
  expect(load).toContain('const query = themeQuery(nativeTheme.shouldUseDarkColors)')
  expect(load.match(/win\.load\w+\(.*\bquery\b/g)).toHaveLength(2)
  const first = await source('renderer/src/main.tsx')
  expect(first.indexOf("dataset['theme'] = firstTheme(location.search)")).toBeGreaterThan(0)
  expect(first.indexOf("dataset['theme']")).toBeLessThan(first.indexOf('createRoot(document'))
})

it('no screen names its own fallback theme', async () => {
  for (const file of ['main.tsx', 'state.tsx', 'views/QuickCapture.tsx', 'components/AppearanceSettings.tsx']) {
    const source = await readFile(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')
    expect(source, file).toContain(file === 'main.tsx' ? 'firstTheme' : 'DEFAULT_THEME')
    expect(source, file).not.toMatch(/(?:\?\?|[^=!]=)\s*'system'/)
    expect(source, file).not.toMatch(/useState<[^>]*>\(\s*window\.matchMedia/)
    expect(source.match(/prefers-color-scheme/g)?.length ?? 0, file).toBeLessThanOrEqual(file === 'main.tsx' ? 0 : 1)
  }
})
