import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { userDataPath, walkFolder } from '../src/main/user-data.js'
import { repoSources } from './helpers/repo.js'

const desktop = new URL('../', import.meta.url)

it('keeps the data folder and keychain name of installs made before the rename to Openus', () => {
  const builder = readFileSync(new URL('electron-builder.yml', desktop), 'utf8')
  expect(builder).toMatch(/^productName: Openus$/m)
  expect(builder).not.toMatch(/extraMetadata/)
  const pkg = JSON.parse(readFileSync(new URL('package.json', desktop), 'utf8')) as { name: string; productName?: string }
  expect(pkg.name).toBe('desktop')
  expect(pkg.productName).toBeUndefined()
  expect(userDataPath('/Users/me/Library/Application Support')).toBe(join('/Users/me/Library/Application Support', 'desktop'))
  expect(userDataPath('C:\\Users\\me\\AppData\\Roaming', 'D:\\custom')).toBe('D:\\custom')
})

it('a start is a walk only when the profile was moved away from the default place and holds a walk folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'walk-'))
  try {
    const usual = userDataPath(root), moved = join(root, 'elsewhere'), bare = join(root, 'bare'), filed = join(root, 'filed')
    for (const folder of [join(usual, 'walk'), join(moved, 'walk'), bare, filed]) mkdirSync(folder, { recursive: true })
    writeFileSync(join(filed, 'walk'), '')
    expect(walkFolder(root, undefined)).toBeUndefined()
    expect(walkFolder(root, '')).toBeUndefined()
    expect(walkFolder(root, usual)).toBeUndefined()
    expect(walkFolder(root, `${usual}/`)).toBeUndefined()
    expect(walkFolder(root, join(root, 'elsewhere', '..', 'desktop'))).toBeUndefined()
    expect(walkFolder(root, usual.toUpperCase())).toBeUndefined()
    expect(walkFolder(root, bare)).toBeUndefined()
    expect(walkFolder(root, filed)).toBeUndefined()
    expect(walkFolder(root, join(root, 'missing'))).toBeUndefined()
    expect(walkFolder(root, moved)).toBe(join(moved, 'walk'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('the walk folder has one reader, it does not ask whether the app is packaged, and no new switch reaches a packaged app', () => {
  const main = repoSources(['apps/desktop/src']), core = repoSources(['packages/core/src'])
  expect(main.find(([file]) => file === 'apps/desktop/src/main/user-data.ts')![1]).not.toMatch(/isPackaged|electron/)
  expect(main.filter(([, text]) => /['"`/\\]walk['"`/\\]/.test(text)).map(([file]) => file)).toEqual(['apps/desktop/src/main/user-data.ts'])
  expect(main.filter(([, text]) => /walkFolder\(/.test(text)).map(([file]) => file).sort()).toEqual(['apps/desktop/src/main/index.ts', 'apps/desktop/src/main/speech.ts', 'apps/desktop/src/main/user-data.ts'])
  const read = new Set<string>()
  for (const [, text] of [...main, ...core]) for (const [, name] of text.matchAll(/process\.env(?:\[['"]|\.)(ENGRAM_[A-Z_]+)/g)) read.add(name!)
  expect([...read].sort()).toEqual([
    'ENGRAM_AGENT_CDP', 'ENGRAM_BATCH_READS', 'ENGRAM_BROWSER_EXTERNAL', 'ENGRAM_CLAUDE_MODEL', 'ENGRAM_CLAUDE_SANDBOX', 'ENGRAM_COMPACT_OBSERVATIONS', 'ENGRAM_DISABLE_GPU',
    'ENGRAM_ENGINE', 'ENGRAM_FRIEND_LOOPBACK', 'ENGRAM_HIDDEN', 'ENGRAM_INDEX_NOW', 'ENGRAM_MOCK_DIR', 'ENGRAM_NO_AUTOTIDY', 'ENGRAM_NO_GIT', 'ENGRAM_ONBOARD_ROOT',
    'ENGRAM_OVERLAY_PREVIEW', 'ENGRAM_SEMANTIC', 'ENGRAM_SESSION_WATCH', 'ENGRAM_SPARES', 'ENGRAM_STALL_PROFILE', 'ENGRAM_STEP_DETAIL', 'ENGRAM_SYSTEM_FRAME',
    'ENGRAM_TEST_DESK', 'ENGRAM_TEST_DESK_LOG', 'ENGRAM_TEST_FAST_SCHEDULE', 'ENGRAM_TEST_HANG_CHAT', 'ENGRAM_TEST_MOCK_GAP_MS', 'ENGRAM_TEST_PERMISSIONS', 'ENGRAM_TEST_SPEECH',
    'ENGRAM_TRACE', 'ENGRAM_USERDATA', 'ENGRAM_VAULT',
  ])
  for (const [file, text] of main) for (const line of text.split('\n')) if (/ENGRAM_TEST_(?!DESK_LOG)/.test(line)) expect(line, file).toMatch(/isPackaged/)
})
