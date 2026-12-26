import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { vaultPaths } from '../../../packages/core/src/vault.js'
import { botFileTools } from '../src/main/file-work.js'
import { DELETE_CARD, pillCards } from '../src/shared/task-waits.js'
import { tIn } from '../src/renderer/src/i18n.js'
import type { Ask } from '../src/main/page-actions.js'
import type { DelegatedTaskDto } from '../src/shared/types.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

let root: string, home: string, stopped: boolean
const trash = vi.fn(async (path: string) => { await rm(path) })
const ask = vi.fn<Ask>(async () => 'approve')
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await mkdtemp(resolve('tmp/file-delete-'))
  home = join(root, 'house')
  await mkdir(join(root, 'private'))
  await mkdir(join(home, 'Documents', 'recipes'), { recursive: true })
  await mkdir(join(root, 'workspace', 'tasks', 'bot-1'), { recursive: true })
  stopped = false
  trash.mockClear()
  ask.mockReset().mockResolvedValue('approve')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const host = (withTrash = true) => ({
  app: { getPath: (name: string) => name === 'home' ? home : join(home, `${name[0]!.toUpperCase()}${name.slice(1)}`) },
  assertDesktopTurnNotStopped: () => { if (stopped) throw new Error('Stopped for this turn') },
  ...(withTrash ? { trash } : {}),
})
const tools = (consent: { ask?: Ask } = { ask }) => botFileTools(vaultPaths(root), 'bot-bot-1', [], [join(root, 'workspace', 'tasks', 'bot-1')], consent, host())
const remover = (consent?: { ask?: Ask }) => tools(consent).find(tool => tool.name === 'delete_file')!
const there = (path: string) => stat(path).then(() => true, () => false)
const run = async (name: string, consent?: { ask?: Ask }) => JSON.parse(await remover(consent).run({ name }, { task: 'tidy' })) as Record<string, unknown>

describe('delete_file asks once on a card and only then moves the file to the Trash', () => {
  it('allowed: the card carries the file name and the handed-in trash function gets the file', async () => {
    const file = join(home, 'Documents', 'recipes', '감자수프 레시피.md')
    await writeFile(file, 'soup')
    expect(await run('감자수프 레시피.md')).toEqual({ deleted: true, name: '감자수프 레시피.md', to: 'trash' })
    expect(ask.mock.calls).toEqual([[{ words: '감자수프 레시피.md', url: DELETE_CARD }]])
    expect(trash).toHaveBeenCalledTimes(1)
    expect(await there(file)).toBe(false)
  })

  it.each([['cancel', 'declined'], ['later', 'not-answered'], ['always', 'declined']] as const)('answered %s: the file stays and the result is a refusal fact', async (answer, reason) => {
    const file = join(root, 'workspace', 'old-budget.csv')
    await writeFile(file, 'a,b')
    ask.mockResolvedValue(answer)
    expect(await run('old-budget.csv')).toEqual({ deleted: false, reason, name: 'old-budget.csv' })
    expect(trash).not.toHaveBeenCalled()
    expect(await there(file)).toBe(true)
  })

  it('a stop while the card is open leaves the file and still returns a refusal fact', async () => {
    const file = join(root, 'workspace', 'draft-poem.txt')
    await writeFile(file, 'x')
    ask.mockImplementation(async () => { stopped = true; return 'cancel' })
    expect(await run('draft-poem.txt')).toEqual({ deleted: false, reason: 'declined', name: 'draft-poem.txt' })
    expect(trash).not.toHaveBeenCalled()
    expect(await there(file)).toBe(true)
  })

  it('a stop that lands with the approval still removes nothing', async () => {
    const file = join(root, 'workspace', 'draft-poem.txt')
    await writeFile(file, 'x')
    ask.mockImplementation(async () => { stopped = true; return 'approve' })
    await expect(remover().run({ name: 'draft-poem.txt' }, { task: 'tidy' })).rejects.toThrow('Stopped')
    expect(trash).not.toHaveBeenCalled()
    expect(await there(file)).toBe(true)
  })

  it('two files of that name: refused with both places, no card', async () => {
    await writeFile(join(home, 'Documents', 'seating-plan.md'), 'a')
    await writeFile(join(home, 'Documents', 'recipes', 'seating-plan.md'), 'b')
    const said = await run('seating-plan.md')
    expect(said).toMatchObject({ deleted: false, reason: 'several-match' })
    expect((said['matches'] as string[]).sort()).toEqual([join(home, 'Documents', 'recipes', 'seating-plan.md'), join(home, 'Documents', 'seating-plan.md')])
    expect(ask).not.toHaveBeenCalled()
    expect(trash).not.toHaveBeenCalled()
  })

  it('one of the two is taken by the place another file tool returned', async () => {
    await writeFile(join(home, 'Documents', 'seating-plan.md'), 'a')
    await writeFile(join(home, 'Documents', 'recipes', 'seating-plan.md'), 'b')
    const finder = tools().find(tool => tool.name === 'find_files')!
    const told = JSON.parse(finder.told!(await finder.run({ query: 'seating plan' }, { task: 'tidy' }))) as { matches: { path: string }[] }
    const inner = told.matches.find(file => file.path.includes('recipes'))!.path
    expect(inner).toBe('~/Documents/recipes/seating-plan.md')
    expect(await run(inner)).toMatchObject({ deleted: true, name: 'seating-plan.md' })
    expect(await readdir(join(home, 'Documents'))).toEqual(expect.arrayContaining(['seating-plan.md']))
    expect(await there(join(home, 'Documents', 'recipes', 'seating-plan.md'))).toBe(false)
  })

  it.each([
    ['the app\'s own notes folder', () => join(root, 'workspace', 'notes', 'kept-line.md')],
    ['a bot\'s work folder', () => join(root, 'workspace', 'tasks', 'bot-1', 'scratch.md')],
    ['the private folder', () => join(root, 'private', 'sealed.md')],
    ['a folder outside the work folder and the document folders', () => join(root, 'elsewhere.md')],
  ])('a file in %s: refused with no card', async (_, at) => {
    const file = at()
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, 'x')
    expect(await run(file)).toMatchObject({ deleted: false, reason: 'not-their-file' })
    expect(ask).not.toHaveBeenCalled()
    expect(trash).not.toHaveBeenCalled()
    expect(await there(file)).toBe(true)
  })

  it('a folder is not deleted and nothing unknown is', async () => {
    expect(await run(join(home, 'Documents', 'recipes'))).toEqual({ deleted: false, reason: 'not-a-file' })
    expect(await run('no-such-thing.md')).toEqual({ deleted: false, reason: 'no-match', matches: [] })
    expect(ask).not.toHaveBeenCalled()
    expect(trash).not.toHaveBeenCalled()
  })
})

describe('the delete gate', () => {
  it('the trash function is never reached without an approved card: no way to ask, or any answer but approve', async () => {
    const file = join(root, 'workspace', 'tax-notes.txt')
    await writeFile(file, 'x')
    expect(await run('tax-notes.txt', {})).toEqual({ deleted: false, reason: 'declined', name: 'tax-notes.txt' })
    for (const answer of ['always', 'cancel', 'later'] as const) {
      ask.mockResolvedValue(answer)
      expect((await run('tax-notes.txt'))['deleted']).toBe(false)
    }
    expect(trash).not.toHaveBeenCalled()
    const order: string[] = []
    ask.mockImplementation(async () => { order.push('card'); return 'approve' })
    trash.mockImplementationOnce(async path => { order.push('trash'); await rm(path) })
    await run('tax-notes.txt')
    expect(order).toEqual(['card', 'trash'])
  })

  it('without a trash function handed in there is no delete tool', () => {
    expect(botFileTools(vaultPaths(root), 'bot-bot-1', [], [join(root, 'workspace', 'tasks', 'bot-1')], { ask }, host(false)).some(tool => tool.name === 'delete_file')).toBe(false)
  })

  it('the tool is on the chat menu, off the plan menu, and its card has allow and decline only', () => {
    const tool = remover()
    expect([tool.acts, tool.buildOnly, tool.effect]).toEqual([false, undefined, 'act'])
    expect(readFileSync(new URL('../src/main/tool-kit.ts', import.meta.url), 'utf8')).toMatch(/PLAN_BLOCKED = \/\^\(team\$\|use_app\$\|delete_file\$\|/)
    const row = readFileSync(new URL('../src/renderer/src/components/ApprovalRow.tsx', import.meta.url), 'utf8')
    expect(row).toContain("mark.url !== DELETE_CARD && <button className=\"secondary\" disabled={busy} onClick={() => void decide('approve-task')}")
    expect(row).toContain("a.url === DELETE_CARD ? t('card.deleteFile', { name: a.words })")
    expect([tIn('ko', 'card.deleteFile', { name: '장보기.txt' }), tIn('en', 'card.deleteFile', { name: 'groceries.txt' })]).toEqual(['장보기.txt 파일을 지울까요?', 'Delete the file groceries.txt?'])
  })
})

it('the pill shows the open delete card of its bot, and it is gone from both once answered', () => {
  const card = { id: 'gone', words: '장보기.txt', host: '', url: DELETE_CARD, at: '2026-12-26T02:00:00Z' }
  const job = (approvals: object[]) => [{ id: 't1', botId: 'lead', state: 'running', approvals } as unknown as DelegatedTaskDto]
  expect(pillCards(job([card]), 'lead')).toEqual([{ task: 't1', id: 'gone', words: '장보기.txt', url: DELETE_CARD, host: '' }])
  expect(pillCards(job([{ ...card, answer: 'approve' }]), 'lead')).toEqual([])
  expect(pillCards(job([{ ...card, answer: 'decline' }]), 'lead')).toEqual([])
})
