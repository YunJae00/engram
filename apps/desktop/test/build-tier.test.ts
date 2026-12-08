import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Engine, ToolSessionJob, ToolSessionResult } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { fitMachine } from '../src/main/runner.js'
import { chatMenu, TOOL_MENU } from '../src/main/tool-kit.js'
import { appWorld, scratchRoot } from './app-jobs.js'
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const MAKES = /^(file_create_|file_edit_|render_file$|excel_write$|word_(write|edit)$|ppt_(build|edit)$|outlook_draft$|app_(set|press|text)$|desktop_|edit_live_document$|compose_live_document$|system_volume$)/
const names = (tools: { name: string }[]): string[] => tools.map(tool => tool.name).sort()
const rows = (menu: 'chat' | 'build'): string[] => Object.keys(TOOL_MENU).filter(name => TOOL_MENU[name] === menu).sort()
const noAttachments = { context: '', paths: [], evidencePaths: [], tools: [] }

it('the app menu is exactly the table, the chat menu is exactly its chat rows, and nothing on the chat menu makes, changes or runs anything', async () => {
  const root = await scratchRoot('build-tier-menu')
  for (const engineId of ['claude', 'codex'] as const) {
    const app = await appWorld(engineId, join(root, engineId))
    const full = await app.toolSet({ channel: app.channel, native: undefined, computerUse: true, attachments: { ...noAttachments, tools: [{ name: 'read_attachment', description: '', argsSchema: {}, run: async () => '' }] }, primary: true })
    expect(names(full), engineId).toEqual(Object.keys(TOOL_MENU).sort())
    expect(names(chatMenu(full)), engineId).toEqual(rows('chat'))
    expect(rows('chat').filter(name => MAKES.test(name))).toEqual([])
    expect(rows('build').filter(name => MAKES.test(name)).length).toBeGreaterThan(10)
  }
}, 60_000)

type Script = (job: ToolSessionJob) => Promise<ToolSessionResult>
const scripted = (jobs: ToolSessionJob[], lead: Script, build: Script): Engine => ({
  id: 'claude', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => { jobs.push(job); return job.tier === 'big' ? build(job) : lead(job) },
}) as unknown as Engine
const held = (job: ToolSessionJob): Promise<ToolSessionResult> => new Promise(done => job.signal?.addEventListener('abort', () => done({ answer: '' }), { once: true }))
const handOff = async (job: ToolSessionJob, said: string, what: string): Promise<ToolSessionResult> => {
  job.onToken?.(said)
  await job.tools.find(tool => tool.name === 'build')!.run({ what })
  return held(job)
}

async function world(name: string, engine: Engine) {
  const root = await scratchRoot(name)
  const one = await openWorld(root, engine)
  await fitMachine(one, root, {}, [], () => undefined)
  return one
}

it('a summary of a named file stays on the small lead, and a slide deck goes to the big tier once, after the lead calls build, with its sentence kept as the first line', async () => {
  const jobs: ToolSessionJob[] = []
  const engine = scripted(jobs, async job => /슬라이드/.test(job.prompt) ? handOff(job, '발표 자료 만들게요.', '분기 실적 슬라이드') : (job.onToken?.('세 줄로 줄였어요.'), { answer: '세 줄로 줄였어요.' }), async job => { job.onToken?.('다 만들었어요.'); return { answer: '다 만들었어요.' } })
  const summary = await answer(await world('build-tier-summary', engine), '회의메모.txt 내용 세 줄로 줄여줘')
  expect(jobs.map(job => job.tier)).toEqual(['small'])
  expect(summary.trace.built).toBeUndefined()
  expect(summary.trace.final.text).toBe('세 줄로 줄였어요.')
  const deckWorld = await world('build-tier-deck', engine)
  const deck = await answer(deckWorld, '분기 실적으로 슬라이드 다섯 장 만들어줘')
  expect(jobs.map(job => job.tier)).toEqual(['small', 'small', 'big'])
  expect(names(jobs[1]!.tools)).toEqual(names(jobs[0]!.tools))
  expect(jobs[1]!.tools.map(tool => tool.name)).toContain('build')
  expect(jobs[1]!.tools.map(tool => tool.name).filter(name => MAKES.test(name))).toEqual([])
  expect(jobs[1]!.native).toBeUndefined()
  expect(jobs[2]!.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['file_create_copy', 'file_edit_package', 'desktop_action', 'search_web']))
  expect(jobs[2]!.tools.map(tool => tool.name)).not.toContain('build')
  expect(jobs[2]!.prompt).toContain('"발표 자료 만들게요."')
  expect(deck.trace.first?.text).toBe('발표 자료 만들게요.')
  expect(deck.trace.final.text).toBe('다 만들었어요.')
  expect(deckWorld.history.filter(row => row.role === 'assistant').map(row => row.text)).toEqual(['발표 자료 만들게요.', '다 만들었어요.'])
}, 60_000)

it('stop ends the turn in either step: during the small lead no build runs, and during the build the turn ends with it', async () => {
  const early: ToolSessionJob[] = [], stopLead = new AbortController()
  const leadHeld = scripted(early, async job => { job.onToken?.('찾아볼게요.'); setTimeout(() => stopLead.abort(), 10); return held(job) }, held)
  const first = await answer(await world('build-tier-stop-lead', leadHeld), '지난달 출장비 정리해서 엑셀로 만들어줘', { signal: stopLead.signal })
  expect([first.trace.end, early.map(job => job.tier)]).toEqual(['stop', ['small']])
  const late: ToolSessionJob[] = [], stopBuild = new AbortController()
  const buildHeld = scripted(late, job => handOff(job, '엑셀 파일 만들게요.', '출장비 표'), job => { setTimeout(() => stopBuild.abort(), 10); return held(job) })
  const second = await answer(await world('build-tier-stop-build', buildHeld), '지난달 출장비 정리해서 엑셀로 만들어줘', { signal: stopBuild.signal })
  expect([second.trace.end, late.map(job => job.tier)]).toEqual(['stop', ['small', 'big']])
  expect(second.trace.built?.said).toBe('엑셀 파일 만들게요.')
}, 60_000)
