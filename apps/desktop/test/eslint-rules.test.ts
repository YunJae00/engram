import { ESLint } from 'eslint'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const eslint = new ESLint({ cwd: root })

async function rulesHit(path: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: join(root, path) })
  return (result?.messages ?? []).map(message => `${message.line}:${message.ruleId}`)
}

describe('eslint repo rules', () => {
  it('reports Korean matched in product code', async () => {
    const code = [
      "export const lamp = /등불/.test('x')",
      "export const kettle = new RegExp('주전자')",
      'export const shelf = `선반 ${lamp}`',
    ].join('\n')
    expect(await rulesHit('apps/desktop/src/main/garden-shed.ts', code)).toEqual(['1:no-restricted-syntax', '2:no-restricted-syntax', '3:no-restricted-syntax'])
    expect(await rulesHit('packages/core/src/orchard.ts', "export const pear = '배나무'")).toEqual(['1:no-restricted-syntax'])
  })

  it('leaves the same Korean text alone in a locale catalog and outside product code', async () => {
    const code = "export const lamp = /등불/.test('x')\n"
    expect(await rulesHit('apps/desktop/src/main/locale/garden-shed.ts', code)).toEqual([])
    expect(await rulesHit('apps/desktop/src/renderer/src/garden-shed.ts', code)).toEqual([])
    expect(await rulesHit('apps/desktop/src/main/garden-shed.ts', "export const lamp = /lantern/.test('x')\n")).toEqual([])
  })

  it('reports JSON state written straight to its file, in product code with and without Korean text of its own', async () => {
    const code = [
      "import { writeFileSync } from 'node:fs'",
      "import fs, { writeFile } from 'node:fs/promises'",
      "export const ledger = (file: string, rows: string[]) => writeFile(file, JSON.stringify(rows, null, 2))",
      "export const tally = (file: string, rows: string[]) => { writeFileSync(file, JSON.stringify(rows)) }",
      "export const shelf = (file: string, rows: string[]) => fs.writeFile(file, JSON.stringify(rows))",
      "export const note = (file: string, text: string) => writeFile(file, text)",
    ].join('\n')
    for (const path of ['apps/desktop/src/main/garden-shed.ts', 'apps/desktop/src/main/ipc.ts', 'packages/core/src/orchard.ts', 'packages/core/src/locale/orchard.ts'])
      expect(await rulesHit(path, code)).toEqual(['3:no-restricted-syntax', '4:no-restricted-syntax', '5:no-restricted-syntax'])
    expect(await rulesHit('apps/desktop/src/renderer/src/garden-shed.ts', code)).toEqual([])
  })

  it('reports skipped, narrowed and conditionally skipped tests in a new test file', async () => {
    const narrowed = (runner: string, mode: string) => [runner, mode].join('.')
    const code = [
      "import { describe, it, test } from 'vitest'",
      `${narrowed('it', 'skip')}('folds the map', () => {})`,
      `${narrowed('describe', 'only')}('compass', () => {})`,
      `${narrowed('it', 'todo')}('reads the tide')`,
      `${narrowed('test', 'skip')}(process.platform !== 'linux', 'needs the linux tray')`,
      `it('boils water', () => { ${narrowed('test', 'skip')}() })`,
      `${narrowed('it', 'skipIf')}(process.platform === 'win32')('rings the bell', () => {})`,
      `${narrowed('describe', 'skipIf')}(!process.env.HARBOR)('harbor', () => {})`,
      "it('pours tea', () => {})",
    ].join('\n')
    expect(await rulesHit('apps/desktop/test/kettle.test.ts', code)).toEqual(['2:no-restricted-syntax', '3:no-restricted-syntax', '4:no-restricted-syntax', '5:no-restricted-syntax', '6:no-restricted-syntax', '7:no-restricted-syntax', '8:no-restricted-syntax'])
  })

  it('keeps the conditional skips of the files that have one today, and nothing else there', async () => {
    const narrowed = (runner: string, mode: string) => [runner, mode].join('.')
    const code = [
      "import { it, test } from 'vitest'",
      `${narrowed('test', 'skip')}(process.platform !== 'darwin', 'needs the dock')`,
      `${narrowed('it', 'skipIf')}(process.platform === 'win32')('rings the bell', () => {})`,
      `${narrowed('it', 'skip')}('folds the map', () => {})`,
      `${narrowed('it', 'only')}('reads the tide', () => {})`,
    ].join('\n')
    expect(await rulesHit('apps/desktop/test/app-icon.test.ts', code)).toEqual(['4:no-restricted-syntax', '5:no-restricted-syntax'])
  })

  it('reports a core mock that leaves out the real module, in every test file', async () => {
    const code = [
      "import { vi } from 'vitest'",
      "vi.mock('core', () => ({ lamp: 1 }))",
      "vi.doMock('core', async () => ({ lamp: 1 }))",
      "vi.mock('core', function () { return { lamp: 1 } })",
      "vi.mock('core', async importOriginal => ({ ...await importOriginal<object>(), lamp: 1 }))",
      "vi.mock('electron', () => ({ app: {} }))",
    ].join('\n')
    for (const path of ['apps/desktop/test/kettle.test.ts', 'apps/desktop/test/app-icon.test.ts'])
      expect(await rulesHit(path, code)).toEqual(['2:no-restricted-syntax', '3:no-restricted-syntax', '4:no-restricted-syntax'])
  })
})
