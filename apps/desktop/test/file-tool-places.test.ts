import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AgentTool } from 'core'
import { vaultPaths } from '../../../packages/core/src/vault.js'
import { botFileTools, type FileHost } from '../src/main/file-work.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

let root: string, home: string
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await mkdtemp(resolve('tmp/file-places-'))
  home = join(root, 'house')
  await mkdir(join(root, 'private'))
  await mkdir(join(home, 'Documents', 'garden'), { recursive: true })
  await mkdir(join(home, 'Pictures'), { recursive: true })
  await mkdir(join(root, 'workspace', 'plans'), { recursive: true })
  await mkdir(join(root, 'workspace', 'tasks', 'bot-1'), { recursive: true })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const renderStub: NonNullable<FileHost['renderTool']> = deps => ({ name: 'render_file', effect: 'act', acts: true, description: '', argsSchema: {}, run: async args => JSON.stringify(await deps.save(String(args['name']), Buffer.from('%PDF-1.4 leaf'), args)) })

it('no file tool of the chat or build menu tells the model the home or the workspace path, and each takes back the place another told', async () => {
  const paths = vaultPaths(root)
  const seed = join(home, 'Documents', 'garden', 'tomato-rows.md'), boxed = join(root, 'workspace', 'plans', 'frost-dates.md'), loose = join(home, 'Pictures', 'bed-layout.md')
  await writeFile(seed, 'six rows')
  await writeFile(boxed, 'late april')
  await writeFile(loose, 'north bed')
  await writeFile(join(root, 'workspace', 'plans', 'compost.md'), 'turn weekly')
  const tools = botFileTools(paths, 'bot-bot-1', [loose], [join(root, 'workspace', 'tasks', 'bot-1')], { ask: async () => 'approve' }, {
    app: { getPath: name => name === 'home' ? home : join(home, `${name[0]!.toUpperCase()}${name.slice(1)}`) },
    assertDesktopTurnNotStopped: () => {}, renderTool: renderStub, trash: path => rm(path),
  })
  const hidden = [root, await realpath(root)]
  const told: Record<string, string[]> = {}
  interface Told { error?: string; content?: string; path: string; taskPath: string; sha256: string; matches: { name: string; path: string; folder: string }[] }
  const call = async (name: string, args: Record<string, unknown>): Promise<Told> => {
    const tool = tools.find(one => one.name === name) as AgentTool
    const raw = await tool.run(args, { task: 'garden notes' }).catch((error: Error) => `that did not work: ${error.message}`)
    const said = tool.told?.(raw) ?? raw
    ;(told[name] ??= []).push(said)
    for (const path of hidden) expect(said, `${name} told ${said}`).not.toContain(path)
    return said.startsWith('{') ? JSON.parse(said) : { error: said }
  }
  const found = await call('find_files', { query: 'tomato rows' })
  expect(found.matches).toEqual([expect.objectContaining({ name: 'tomato-rows.md', path: '~/Documents/garden/tomato-rows.md', folder: '~/Documents/garden' })])
  expect((await call('file_read', { path: found.matches[0]!.path })).content).toBe('six rows')
  expect((await call('find_files', { query: 'frost' })).matches[0]!.path).toBe('plans/frost-dates.md')
  expect(await call('file_read', { path: 'plans/frost-dates.md' })).toMatchObject({ path: 'plans/frost-dates.md', content: 'late april' })
  expect(await call('file_read', { path: loose })).toMatchObject({ path: '~/Pictures/bed-layout.md', content: 'north bed' })
  expect((await call('file_read', { path: '~/Pictures/bed-layout.md' })).content).toBe('north bed')
  expect((await call('file_read', { path: 'plans/nothing-here.md' })).error).toContain('that did not work')
  const copy = await call('file_create_copy', { name: 'sowing-plan.md', content: 'peas first' })
  expect(copy.taskPath).toBe('./sowing-plan.md')
  expect((await call('file_read', { path: copy.path })).content).toBe('peas first')
  expect((await call('file_create_copy', { name: 'sowing-plan-2.md', content: 'peas, then beans', sourcePath: copy.path, expectedSha256: copy.sha256 })).sha256).toMatch(/^[a-f0-9]{64}$/)
  expect((await call('file_create_copy', { name: 'handed.md', fromPath: copy.taskPath })).sha256).toBe(copy.sha256)
  const book = await call('file_create_workbook', { name: 'harvest.xlsx', sheet: 'Beds', rows: [['bed', 'kg'], ['north', 4]] })
  expect((await call('file_read_workbook', { path: book.path, sheet: 'Beds' })).error).toBeUndefined()
  const parts = await call('file_read_package', { path: book.path })
  expect(parts.error).toBeUndefined()
  await call('file_edit_package', { sourcePath: book.path, expectedSha256: '0'.repeat(64), name: 'harvest.xlsx', edits: [{ part: 'xl/workbook.xml', before: 'a', after: 'b' }] })
  await call('render_file', { name: 'beds.pdf', html: '<p>beds</p>' })
  await call('work_calculate', { calculations: [{ id: 'total', operation: 'add', values: [4, 2] }] })
  expect(await call('file_move', { moves: [{ from: 'plans/compost.md', to: 'plans/soil/compost.md' }] })).toMatchObject({ moved: 1, folders: [{ folder: 'plans/soil', files: ['compost.md'] }] })
  expect((await call('file_move', { moves: [{ from: found.matches[0]!.path, to: 'plans/tomato-rows.md' }] })).error).toContain('that did not work')
  expect(await call('delete_file', { name: 'plans/frost-dates.md' })).toEqual({ deleted: true, name: 'frost-dates.md', to: 'trash' })
  expect(await call('delete_file', { name: 'bed-layout.md' })).toMatchObject({ deleted: false })
  expect(Object.keys(told).sort()).toEqual(tools.map(tool => tool.name).sort())
  const script = join(root, 'workspace', 'plans', 'water.sh'), line = `cat ${join(root, 'workspace', 'plans', 'beds.txt')}`
  await writeFile(script, line)
  const reader = tools.find(one => one.name === 'file_read')!
  expect(JSON.parse(reader.told!(await reader.run({ path: 'plans/water.sh' }, { task: 'garden notes' })))).toMatchObject({ path: 'plans/water.sh', content: line })
})
