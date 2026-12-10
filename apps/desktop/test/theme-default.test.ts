import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.root } }))
import { loadSettings } from '../src/main/settings.js'
import { DEFAULT_THEME } from '../src/shared/theme.js'

async function freshRoot(name: string): Promise<string> {
  await mkdir(resolve('tmp'), { recursive: true })
  fixture.root = await mkdtemp(resolve(`tmp/${name}-`))
  return fixture.root
}

it('opens a fresh install in the light theme whatever the OS uses', async () => {
  expect(DEFAULT_THEME).toBe('light')
  await freshRoot('theme-fresh')
  expect((await loadSettings()).theme).toBe('light')
})

it('falls back to the light theme for an unreadable choice and keeps a saved one', async () => {
  const root = await freshRoot('theme-saved')
  await writeFile(resolve(root, 'settings.json'), JSON.stringify({ theme: 'sepia' }))
  expect((await loadSettings()).theme).toBe('light')
  await writeFile(resolve(root, 'settings.json'), JSON.stringify({ theme: 'system' }))
  expect((await loadSettings()).theme).toBe('system')
})

it('paints no window from the OS colour scheme before the saved choice arrives', async () => {
  const files = ['main.tsx', 'state.tsx', 'views/QuickCapture.tsx', 'components/AppearanceSettings.tsx']
  for (const file of files) {
    const source = await readFile(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')
    expect(source, file).toContain('DEFAULT_THEME')
    expect(source, file).not.toMatch(/(?:\?\?|[^=!]=)\s*'system'/)
    expect(source, file).not.toMatch(/useState<[^>]*>\(\s*window\.matchMedia/)
    expect(source.match(/prefers-color-scheme/g)?.length ?? 0, file).toBeLessThanOrEqual(file === 'main.tsx' ? 0 : 1)
  }
})
