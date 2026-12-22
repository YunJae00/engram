import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { vaultPaths } from '../../../packages/core/src/vault.js'

const fake = vi.hoisted(() => ({ home: '', request: vi.fn(), openPath: vi.fn(), bind: vi.fn(), preview: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => fake.home }, shell: { openPath: fake.openPath }, screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) }, ipcMain: { removeHandler: vi.fn(), handle: vi.fn() }, nativeImage: {} }))
vi.mock('../src/main/office-host.js', () => ({ officeApps: () => ({ word: true, powerpoint: true, excel: true, outlook: true }), officeSupported: () => true, officeRequest: fake.request }))
vi.mock('../src/main/desktop-control.js', () => ({ assertDesktopTurnNotStopped: () => {} }))
vi.mock('../src/main/desktop-access.js', () => ({ bindDesktopForLane: fake.bind }))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn(), officeWorkPreview: () => fake.preview }))
vi.mock('../src/main/application-work.js', () => ({ applicationWork: () => ({ signal: undefined, show: vi.fn() }), clearApplicationWork: vi.fn() }))
import { officeBuildTools, type OfficeOutputs } from '../src/main/office-agent.js'
import { officeAgentTools } from '../src/main/office-live.js'
import { appOffice } from '../src/main/office-port.js'
const officeFor = (lane: string, outputs?: OfficeOutputs) => officeAgentTools(lane, officeBuildTools(outputs, () => {}), appOffice)
import { createRequire } from 'node:module'
const JSZip = createRequire(resolve('packages/core/package.json'))('jszip') as typeof import('../../../packages/core/node_modules/jszip')
import { taskOutputs } from '../src/main/file-work.js'

const THEME = { field: '#1F2937', accent: '#7C3AED', fonts: { title: 'Pretendard', body: 'Pretendard' } }
let root: string, task: string
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await mkdtemp(resolve('tmp/office-compose-'))
  fake.home = join(root, 'home')
  task = join(root, 'workspace', 'tasks', 'bot-one')
  await mkdir(task, { recursive: true })
  for (const spy of [fake.request, fake.openPath, fake.bind, fake.preview]) spy.mockReset()
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const tools = () => officeFor('bot-one', taskOutputs(vaultPaths(root), async () => task))
const slides = [{ title: '4분기 출시 계획' }, { title: '일정', bullets: ['12월 3일 출시', '랜딩 페이지 금요일 공유'] }]

it('builds a deck headlessly into the task outputs, linked in the chat, without opening PowerPoint', async () => {
  const result = JSON.parse(await tools().find(t => t.name === 'ppt_build')!.run({ slides, theme: THEME, saveAs: '/Users/someone/Documents/Openus/plan.pptx' }, { task: '슬라이드 만들어줘' }))
  expect(result.markdownLink).toMatch(/^\[plan\.pptx\]\(engram-artifact:/)
  expect(result.slides).toBe(2)
  expect(result.path.startsWith(vaultPaths(root).workspace) || result.path.includes('.engram')).toBe(true)
  expect(result.taskPath).toBe(join(await import('node:fs/promises').then(fs => fs.realpath(task)), 'plan.pptx'))
  expect((await readFile(result.path)).subarray(0, 2).toString()).toBe('PK')
  expect(fake.request).not.toHaveBeenCalled()
  expect(fake.openPath).not.toHaveBeenCalled()
  expect(fake.bind).not.toHaveBeenCalled()
  await expect(stat(join(fake.home, 'Openus'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat('/Users/someone/Documents/Openus/plan.pptx')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('writes a Word document the same way, without opening Word', async () => {
  const tool = tools().find(t => t.name === 'word_write')!
  const args = { title: '회의록', blocks: [{ kind: 'title', text: '제품 출시 회의록' }, { kind: 'bullets', items: ['출시일 12월 3일'] }], theme: THEME }
  const first = JSON.parse(await tool.run(args, { task: '회의록 문서로 만들어줘' }))
  expect(first.markdownLink).toMatch(/^\[회의록\.docx\]\(engram-artifact:/)
  expect(first.blocks).toBe(2)
  expect((await readdir(task)).filter(name => name.endsWith('.docx'))).toEqual(['회의록.docx'])
  expect(fake.request).not.toHaveBeenCalled()
  expect(fake.openPath).not.toHaveBeenCalled()
  await expect(stat(join(fake.home, 'Openus'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('replaces this turn\'s own file when a second input is built under its name, and shows only the last', async () => {
  const { outputCards } = await import('../../../packages/core/src/agent-session-result.js')
  for (const [name, ext, input] of [['word_write', 'docx', (text: string) => ({ title: 'report', blocks: [{ kind: 'paragraph', text }], theme: THEME })], ['ppt_build', 'pptx', (text: string) => ({ slides: [{ title: text }], saveAs: 'report.pptx', theme: THEME })]] as const) {
    const tool = officeFor('bot-one', taskOutputs(vaultPaths(root), async () => task, undefined, `turn-${ext}`)).find(t => t.name === name)!
    const run = async (text: string) => { const args = input(text), observation = await tool.run(args, { task: '보고서' }); return { step: { tool: name, args, observation }, receipt: JSON.parse(observation) as { markdownLink: string; artifact: string; taskPath: string; path: string } } }
    const sales = await run('sales'), costs = await run('costs')
    expect(sales.receipt.markdownLink).toMatch(new RegExp(`^\\[report\\.${ext}\\]\\(engram-artifact:`))
    expect(costs.receipt.markdownLink).toMatch(new RegExp(`^\\[report\\.${ext}\\]\\(engram-artifact:`))
    expect(costs.receipt.taskPath).toBe(sales.receipt.taskPath)
    expect((await readdir(task)).filter(file => file.endsWith(`.${ext}`))).toEqual([`report.${ext}`])
    await expect(stat(sales.receipt.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readFile(costs.receipt.path)).equals(await readFile(costs.receipt.taskPath))).toBe(true)
    const steps = [sales.step, costs.step] as unknown as Parameters<typeof outputCards>[0]
    const last = [{ name: `report.${ext}`, href: /\(engram-artifact:([^)]+)\)$/.exec(costs.receipt.markdownLink)![1]! }]
    expect(sales.receipt.markdownLink).not.toContain(last[0]!.href)
    expect(outputCards(steps, `보고서: ${sales.receipt.markdownLink}`)).toEqual([{ ...last[0]!, replaces: [/\(engram-artifact:([^)]+)\)$/.exec(sales.receipt.markdownLink)![1]!] }])
    expect(outputCards(steps, `보고서: ${costs.receipt.markdownLink}`)).toEqual([])
    expect(outputCards(steps, '다 만들었어요.')).toEqual(last)
    const again = await run('sales')
    expect((await readFile(again.receipt.path)).equals(await readFile(again.receipt.taskPath))).toBe(true)
  }
})

it('keeps the file an earlier turn made when a later turn builds under its name', async () => {
  const first = JSON.parse(await officeFor('bot-one', taskOutputs(vaultPaths(root), async () => task, undefined, 'turn-1')).find(t => t.name === 'ppt_build')!.run({ slides: [{ title: '3분기 실적' }], saveAs: '3분기 실적 보고.pptx', theme: THEME }, { task: 'PPT' }))
  const before = await readFile(first.taskPath)
  const tool = officeFor('bot-one', taskOutputs(vaultPaths(root), async () => task, undefined, 'turn-2')).find(t => t.name === 'ppt_build')!
  const later = JSON.parse(await tool.run({ slides: [{ title: '4분기 계획' }], saveAs: '3분기 실적 보고.pptx', theme: THEME }, { task: 'PPT' }))
  expect(later.artifact).not.toBe(first.artifact)
  expect(later.markdownLink).toMatch(/^\[3분기 실적 보고-2\.pptx\]/)
  expect(later.verification).toContain('Saved as 3분기 실적 보고-2.pptx')
  expect(basename(later.taskPath)).toBe('3분기 실적 보고-2.pptx')
  expect((await readFile(first.taskPath)).equals(before)).toBe(true)
  expect((await readFile(first.path)).subarray(0, 2).toString()).toBe('PK')
  const again = JSON.parse(await tool.run({ slides: [{ title: '4분기 계획 수정' }], saveAs: '3분기 실적 보고.pptx', theme: THEME }, { task: 'PPT' }))
  expect(again.taskPath).toBe(later.taskPath)
  expect((await readdir(task)).filter(file => file.endsWith('.pptx')).sort()).toEqual(['3분기 실적 보고-2.pptx', '3분기 실적 보고.pptx'])
  expect((await readFile(first.taskPath)).equals(before)).toBe(true)
})

it('says a built deck is done and lists its slides; refuses the same deck with broken characters before saving it', async () => {
  const stored = [
    { title: '3분기 실적 보고', subtitle: '팀 회의 자리' },
    { title: '3분기 요약', bullets: ['매출: 수시 입력 (전분기 대\uFFFD 수시 입력)', '영업이익: 수시 입력', '목표 대매출: 수시 입력', '전사적인 추이: 수시 입력'] },
    { title: '주요 지표', table: { rows: [['지표', '목표', '실적', '달성률'], ['매출', '수시 입력', '수시 입력', '수시 입력']] } },
    { title: '분\uFFFD류 달성 요인과 고전 요인', bullets: ['달성 요인: 내역 입력', '고전 요인: 내역 입력', '거실론: 내역 입력'] },
    { title: '4분기 개선 계획', bullets: ['다음 분기 목표: 수시 입력'] },
  ]
  const build = tools().find(t => t.name === 'ppt_build')!
  const refusal = await build.run({ slides: stored, saveAs: '3분기 실적 보고.pptx', theme: THEME }, { task: 'PPT 5장' }).then(() => '', (error: Error) => error.message)
  expect(refusal).toContain('대\uFFFD (slide 2)')
  expect(refusal).toContain('분\uFFFD류 (slide 4)')
  expect(refusal).toContain('ppt_build again')
  expect(await readdir(task)).toEqual([])
  expect(refusal).toMatch(/^Nothing was built/)
  const fixed = stored.map(slide => JSON.parse(JSON.stringify(slide).replaceAll('대\uFFFD', '대비').replaceAll('분\uFFFD류', '분류')) as typeof slide)
  const receipt = JSON.parse(await build.run({ slides: fixed, saveAs: '3분기 실적 보고.pptx', theme: THEME }, { task: 'PPT 5장' }))
  expect(receipt.verification).toContain('do not read it back or build it again')
  expect(receipt.verification).toContain('1. 3분기 실적 보고 / 2. 3분기 요약 / 3. 주요 지표')
  expect(receipt.verification).toContain('Verified in the file: 5 slides')
  expect(receipt.titles).toHaveLength(5)
  expect(receipt.mistyped).toBeUndefined()
  expect(await readdir(task)).toEqual(['3분기 실적 보고.pptx'])
  const clean = JSON.parse(await tools().find(t => t.name === 'ppt_build')!.run({ slides: [{ title: '3분기 실적 보고' }, { title: '요약', bullets: ['매출: 수치 입력 (전분기 대비 수치 입력)', '결론: 내역 입력'] }], theme: THEME }, { task: 'PPT' }))
  expect(clean.mistyped).toBeUndefined()
})

it('refuses a deck with a word garbled while typing, names it, writes no file, and builds the same deck once the lead writes the word again', async () => {
  const tool = officeFor('bot-one', taskOutputs(vaultPaths(root), async () => task)).find(t => t.name === 'ppt_build')!
  const deck = [{ title: '봄 소풍 안내' }, { title: '모이는 곳', bullets: ['정문 앞 9시, 도시\uFFFD은 각자 챙겨 와요'] }]
  const refusal = await tool.run({ slides: deck, saveAs: '봄 소풍.pptx', theme: THEME }, { task: '소풍 안내 PPT' }).then(() => '', (error: Error) => error.message)
  expect(refusal).toMatch(/^Nothing was built/)
  expect(refusal).toContain('도시\uFFFD은 (slide 2)')
  expect(await readdir(task)).toEqual([])
  const rewritten = [deck[0]!, { title: '모이는 곳', bullets: ['정문 앞 9시, 도시락은 각자 챙겨 와요'] }]
  const receipt = JSON.parse(await tool.run({ slides: rewritten, saveAs: '봄 소풍.pptx', theme: THEME }, { task: '소풍 안내 PPT' }))
  expect(receipt.verification).toContain('every one with the text you gave.')
  expect(receipt.verification).not.toMatch(/corrected|but for the words/)
  const xml = (await Promise.all(Object.values((await JSZip.loadAsync(await readFile(receipt.path))).files).filter(file => /slide\d+\.xml$/.test(file.name)).map(file => file.async('string')))).join('')
  expect(xml).toContain('도시락은 각자 챙겨 와요')
  expect(await readdir(task)).toEqual(['봄 소풍.pptx'])
})

it('refuses a Word file with a garbled word the same way, and writes it once the word is written again', async () => {
  const tool = officeFor('bot-one', taskOutputs(vaultPaths(root), async () => task)).find(t => t.name === 'word_write')!
  const blocks = (word: string) => [{ kind: 'title', text: '동아리 회비 안내' }, { kind: 'paragraph', text: `이번 학기 회비는 ${word} 2만 원이에요.` }]
  const refusal = await tool.run({ blocks: blocks('1인\uFFFD당'), saveAs: '회비 안내.docx' }, { task: '회비 안내문' }).then(() => '', (error: Error) => error.message)
  expect(refusal).toMatch(/^Nothing was built/)
  expect(refusal).toContain('word_write again')
  expect(await readdir(task)).toEqual([])
  const receipt = JSON.parse(await tool.run({ blocks: blocks('1인당'), saveAs: '회비 안내.docx' }, { task: '회비 안내문' }))
  expect(receipt.titles).toEqual(['동아리 회비 안내'])
  expect(await readdir(task)).toEqual(['회비 안내.docx'])
})

it('hands in one file when the same deck is built again', async () => {
  const tool = tools().find(t => t.name === 'ppt_build')!
  const first = JSON.parse(await tool.run({ slides, theme: THEME }, { task: '슬라이드' }))
  const second = JSON.parse(await tool.run({ slides, theme: THEME }, { task: '슬라이드' }))
  expect(second.artifact).toBe(first.artifact)
  expect(second.taskPath).toBe(first.taskPath)
  expect((await readdir(task)).filter(name => name.endsWith('.pptx'))).toHaveLength(1)
})

it('hands in one file when the same deck is built again seconds later (built bytes carry a timestamp)', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'))
    const tool = tools().find(t => t.name === 'ppt_build')!
    const first = JSON.parse(await tool.run({ slides, theme: THEME }, { task: '슬라이드' }))
    vi.setSystemTime(new Date('2026-11-15T12:00:07Z'))
    const second = JSON.parse(await tool.run({ slides, theme: THEME }, { task: '슬라이드' }))
    expect(second.artifact).toBe(first.artifact)
    expect((await readdir(task)).filter(name => name.endsWith('.pptx'))).toHaveLength(1)
  } finally { vi.useRealTimers() }
})

it('refuses to compose where no outputs are kept instead of writing to Documents', async () => {
  const tool = officeFor('standing-watch').find(t => t.name === 'ppt_build')!
  await expect(tool.run({ slides, theme: THEME }, { task: 'Build slides' })).rejects.toThrow('keeps its outputs')
  await expect(stat(join(fake.home, 'Openus'))).rejects.toMatchObject({ code: 'ENOENT' })
})
