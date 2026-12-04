import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { vaultPaths } from '../../../packages/core/src/vault.js'
import { skillIndexLines } from '../../../packages/core/src/prompt.js'
import { skipWalls } from '../../../packages/core/src/team-hire-tools.js'
import { fileWorkTools } from '../../../packages/core/src/file-work.js'
import { priorOutputLines } from '../../../packages/core/src/prior-outputs.js'
import { runToolSession, type AgentTool, type EngineCwd, type ToolSessionJob } from 'core'
vi.mock('electron', () => ({
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 8, height: 8 }) }) },
  ipcMain: { removeHandler: vi.fn(), handle: vi.fn() },
}))
vi.mock('../src/main/desktop-access.js', () => ({ desktopOwner: () => undefined }))
import { readChatAttachments, saveChatAttachment } from '../src/main/chat-attachments.js'
import { taskRecall } from '../src/main/comet-memory.js'

const TOOL_NAME = /\b[a-z]+(?:_[a-z]+)+\b/
let root: string
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await mkdtemp(resolve('tmp/turn-lines-'))
  for (const path of [vaultPaths(root).inbox, vaultPaths(root).notes, vaultPaths(root).sources]) await mkdir(path, { recursive: true })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const outOfCalls = async (): Promise<string> => {
  let said = ''
  const engine = { id: 'claude', runTools: async (job: ToolSessionJob) => { const read = job.tools.find(tool => tool.name === 'read_open_page')!; for (let i = 0; i <= 300; i++) said = String(await read.run({})); return { answer: '' } } }
  const tools = ['open_page', 'read_open_page'].map(name => ({ name, description: name, argsSchema: {}, run: async () => '수목원 휴관일 안내 페이지' }))
  await runToolSession({ engine: engine as never, workdir: 'C:/tmp' as EngineCwd, tools }, '수목원 휴관일 확인해줘')
  return said
}
const walled = async (): Promise<string> => {
  const open: AgentTool = { name: 'open_page', description: '', argsSchema: {}, run: async () => 'ASK: 이 페이지는 로그인이 필요해요.' }
  return String(await skipWalls(open).run({ url: 'https://members.example/arboretum' }, { task: '' }))
}
const recall = (): string => taskRecall({ search: () => [{ id: 'n-1' }], get: () => ({ front: { id: 'n-1', status: 'current', type: 'decision' }, body: '수목원은 월요일에 쉰다' }) } as never, '수목원 휴관일')
const attached = async (): Promise<string> => {
  const paths = vaultPaths(root)
  const files = [await saveChatAttachment(paths, '나무지도.png', Buffer.from('valid image')), await saveChatAttachment(paths, '산책로.csv', Buffer.from('구간,거리\n숲길,1.2km\n')), await saveChatAttachment(paths, '빈파일.pdf', Buffer.from('%PDF-1.4\n'))]
  return (await readChatAttachments(paths, files.map(file => file.id))).context
}

it('turn lines at today\'s state: their sizes, and the tool names and old product words they carry', async () => {
  const scheduled = /'(This is a scheduled task\.[^']*)'/.exec(readFileSync(new URL('../src/main/task-runner.ts', import.meta.url), 'utf8'))![1]!
  const lines = { scheduled, calls: await outOfCalls(), wall: await walled(), recall: recall().split('\n').slice(0, 2).join('\n'), skills: skillIndexLines([{ name: '수목원 예약', description: '예약 페이지 순서' }])[0]! }
  expect(Object.fromEntries(Object.entries(lines).map(([name, text]) => [name, text.length]))).toEqual({ scheduled: 330, calls: 215, wall: 320, recall: 457, skills: 216 })
  expect(Object.entries(lines).filter(([, text]) => TOOL_NAME.test(text)).map(([name]) => name)).toEqual(['scheduled', 'wall', 'recall', 'skills'])
  expect(lines.recall).toContain('Cosmos')
  const context = await attached()
  expect(context).toContain('Files are not imported into Cosmos.')
  expect(context).toContain('call read_attachment with id')
  expect(context).toMatch(/saved copy: "\//)
})

it('an earlier output is not opened by its display name: file_read takes only an absolute path today, so the earlier-outputs line keeps its paths', async () => {
  const read = fileWorkTools({ directory: root, approveRead: async () => true }).find(tool => tool.name === 'file_read')!
  await expect(read.run({ path: '수목원-정리.docx' }, { task: '' })).rejects.toThrow('Supply an absolute path to a supported saved file.')
  expect(priorOutputLines([{ name: '수목원-정리.docx', path: '/w/out/수목원-정리.docx' }])).toBe('Files you saved earlier in this conversation (your own outputs; reopen them with file_read when the work continues):\n- 수목원-정리.docx: /w/out/수목원-정리.docx')
})
