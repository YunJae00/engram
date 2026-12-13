import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeJob, createTask, jobFacts, runBot, sessionShape, updateTask, type AgentTool, type Engine, type NativeTools, type PromptContext, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { contextText, HELPER_PERSONA, PLAN_RULE, promptParts, sessionFlags, SPEAK_RULE, whoLine, type Persona, type SessionFlags } from '../../../packages/core/src/prompt.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { REPO, repoSources } from './helpers/repo.js'

const parent = JSON.parse(readFileSync(new URL('fixtures/prompts-parent.json', import.meta.url), 'utf8')) as Record<string, unknown>
const scratch: string[] = []
afterEach(async () => { vi.useRealTimers(); await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const tool = (name: string): AgentTool => ({ name, description: `does ${name}`, argsSchema: { type: 'object', properties: { q: { type: 'string' } } }, run: async () => '' })
const recorder = (id: string, jobs: ToolSessionJob[]): Engine => ({
  id, desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '됐어요.' } },
}) as unknown as Engine
const native = (more: Partial<NativeTools> = {}): NativeTools => ({ cwd: '/vault/workspace/tasks/bot-1', readRoots: [], decide: async () => ({ behavior: 'allow' }), ...more })
const history = [{ role: 'user' as const, text: '다음 주 목요일에 부모님이랑 제주도 가' }, { role: 'assistant' as const, text: '좋겠어요. 날씨 한번 볼게요.' }]
const web0 = parent['lead-web'] as { system: string; prompt: string }
const lineOf = (text: string, from: string): string => text.slice(text.indexOf(from), text.indexOf('\n', text.indexOf(from)))
const built = (flags: SessionFlags, persona?: Persona, self?: { name: string }): string => { const { who, canDo, speak, gates } = promptParts(flags, persona, self); return [who, canDo, speak, gates].filter(Boolean).join('\n') }

describe('one prompt builder: every role builds its system text from the four parts of the menu it is offered', () => {
  it('a fresh question sees that an interrupted job delivered no result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prompt-builder-'))
    scratch.push(dir)
    const jobs: ToolSessionJob[] = []
    const world = await openWorld(dir, recorder('mock', jobs))
    const task = await createTask(world.paths, 'Compare ferry routes around the bay', world.botId)
    await updateTask(world.paths, task.id, row => {
      row.awaitingEmployees = true
      row.team = { ask: row.goal, hires: 1, maxHires: 4, maxDepth: 2, big: false, members: [{ id: 'm1', parentId: null, depth: 1, role: '지민', brief: 'Check the west route', background: true, state: 'released', ended: 'stopped', sessionKey: 'member-1', hiredAt: row.createdAt }] }
      closeJob(row, 'stopped', 'Stopped by the person')
    })
    await answer(world, '7 곱하기 8은?', { tools: [] })
    expect(jobs[0]!.prompt).toContain('stopped without a result delivered')
    expect(jobs[0]!.prompt).toContain('unnamed helper [stopped; no result delivered]')
    expect(jobs[0]!.prompt).not.toContain('its result is already in this chat')
  })
  it('lead, lookup, desk, codex, teammate, warm and helper prompts are the four parts of their own menu, and every turn note is data carried in the turn', async () => {
  const out: Record<string, { system: string; prompt: string; persona?: Persona }> = {}
  const lead = async (name: string, engineId: string, tools: AgentTool[], task: string, options: Parameters<typeof runBot>[2]) => {
    const jobs: ToolSessionJob[] = []
    await runBot({ engine: recorder(engineId, jobs), workdir: { root: '/tmp/w' } as never, tools }, task, { guided: false, ...options })
    out[name] = { system: jobs[0]!.system, prompt: jobs[0]!.prompt, persona: options?.persona }
    expect(jobs[0]!.system, name).toBe(built(sessionFlags(tools, { ...(options?.lookup ? { lookup: true } : {}), ...(options?.native ? { native: options.native } : {}) }), options?.persona))
  }
  const web = ['search_web', 'open_page', 'read_pages', 'search_memory', 'search_chats', 'keep_in_mind', 'schedule', 'offer_study', 'open_skill'].map(tool)
  await lead('lead-web', 'claude', web, '엔비디아 오늘 주가 알려줘', { memory: 'The person is 민호.', history, onScreen: 'screen text', context: { attachments: 'note one', turn: 'note two' }, resume: 'step 1 done', skills: [{ name: 'stock', description: 'reads a quote' }] })
  await lead('lead-bare', 'claude', [], '안녕하세요', {})
  await lead('lead-lookup', 'claude', web.slice(0, 3), '도쿄 날씨', { lookup: true })
  const desk = ['file_read', 'file_read_package', 'file_edit_package', 'file_move', 'file_create_workbook', 'app_read', 'open_app', 'page_steps', 'assign', 'open_page'].map(tool)
  await lead('lead-desk', 'claude', desk, 'fixtures 정리해줘', { native: native({ workspace: '/vault/workspace', mode: 'once' }), history })
  await lead('lead-codex', 'codex', desk.slice(0, 5), '보고서 고쳐줘', { native: native({ mode: 'each' }) })
  await lead('teammate', 'claude', web.slice(0, 3), '서울 날씨 찾아줘', { role: 'deep', persona: { who: 'You are 도윤, on the team.', rule: 'Bring back what you found.' }, lookup: true, session: 'member-1' })
  expect(sessionShape({ engine: { id: 'claude' } as Engine, tools: desk }, { native: native({ workspace: '/vault/workspace', mode: 'once' }) }).system).toBe(out['lead-desk']!.system)
  expect(sessionShape({ engine: { id: 'codex' } as Engine, tools: web }).system).toBe(built(sessionFlags(web)))

  const helperJobs: ToolSessionJob[] = []
  await lookAsHelper({ channel: 'bot-1', engine: recorder('claude', helperJobs), workdir: { root: '/tmp/w' } as never, guided: false, toolsFor: async () => web, onStep: () => {} }, '동네 도서관 휴관일', 0)
  const helperTools = web.filter(one => helperJobs[0]!.tools.some(offered => offered.name === one.name))
  expect(helperJobs[0]!.system).toBe(built(sessionFlags(helperTools, { lookup: true }), HELPER_PERSONA))
  expect(helperJobs[0]!.system.split('\n')[0]).toBe(HELPER_PERSONA.who)
  expect(helperJobs[0]!.prompt).not.toContain(HELPER_PERSONA.who)
  expect(helperJobs[0]!.tools.some(tool => tool.name === 'collect_results')).toBe(false)

  for (const [name, job] of Object.entries(out)) {
    expect(job.system.split('\n')[0] === whoLine(), name).toBe(!job.persona)
    expect(job.system.split(SPEAK_RULE).length - 1, name).toBe(job.persona ? 0 : 1)
  }
  for (const part of ['The person is 민호.', 'screen text', 'note one', 'note two', 'step 1 done', '- stock: reads a quote', 'Task: 엔비디아 오늘 주가 알려줘']) expect(out['lead-web']!.prompt).toContain(part)
  expect(out['lead-web']!.system).not.toMatch(/지민|민호|screen text|note one|step 1 done/)
  expect(out['lead-desk']!.system).toContain('hand work to teammates')
  expect(out['lead-desk']!.system).not.toMatch(/hire_members|review_member/)
  expect(out['lead-codex']!.system).toContain('Commands are not sandboxed: touch only what this request needs. The person approves each command; a declined one is not retried.')
  expect(out['lead-desk']!.system).toContain('The person approves command use once.')
  expect(out['lead-codex']!.system).toBe(sessionShape({ engine: { id: 'claude' } as Engine, tools: desk.slice(0, 5) }, { native: native({ mode: 'each' }) }).system)

  const buildNote = contextText({ build: { what: '날씨 표', said: '날씨 확인할게요.', heard: [] } })
  expect(buildNote).toContain(JSON.stringify('날씨 확인할게요.'))
  expect(buildNote).not.toMatch(/greet|restate|Do not|Write nothing/i)
  expect(contextText({})).toBe('')

  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-26T09:00:00+09:00'))
  const pieces = { roster: 'company note', attachments: 'attached a.md', recovery: 'recovery note', turn: 'turn note', team: 'team note', outputs: 'outputs note' }
  for (const [name, context] of [['context-full', { ...pieces, plan: true }], ['context-some', { team: 'team note' }], ['context-none', {}]] as [string, PromptContext][]) {
    const jobs: ToolSessionJob[] = []
    const dir = await mkdtemp(join(tmpdir(), 'prompt-builder-'))
    scratch.push(dir)
    const world = await openWorld(dir, recorder('mock', jobs))
    await answer(world, '날씨 정리해줘', { tools: web.slice(0, 2), context: () => context })
    const job = jobs[0]!
    expect(job.system, name).toBe(built(sessionFlags(job.tools.filter(one => one.name !== 'collect_results') as AgentTool[]), undefined, { name: 'Openus' }))
    expect(job.prompt, name).toContain(jobFacts([], 'b-none'))
    expect(job.prompt, name).not.toContain(pieces.roster)
    for (const value of Object.values({ ...context, roster: undefined }).filter((value): value is string => typeof value === 'string')) {
      expect(job.prompt, name).toContain(value)
      expect(job.system, name).not.toContain(value)
    }
    expect(job.prompt.includes(PLAN_RULE), name).toBe(context.plan === true)
    expect(job.system.length, name).toBeLessThan((parent[name] as { system: string }).system.length)
  }
  })

  it('an unrelated recurring request sees the schedule ability in the prompt and the schedule rules in its tool', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prompt-builder-'))
    scratch.push(dir)
    const jobs: ToolSessionJob[] = []
    await answer(await openWorld(dir, recorder('mock', jobs)), '매주 화요일 아침에 시립미술관 전시 새 소식 알려줘')
    const schedule = jobs[0]!.tools.find(tool => tool.name === 'schedule')!
    expect(jobs[0]!.system).not.toContain(schedule.description)
    expect(jobs[0]!.system).not.toMatch(/\bschedule\b/)
    expect(JSON.stringify(schedule.argsSchema)).toMatch(/"time":\{"type":"string","description":"[^"]+"\}/)
  })

  it('no tool description carries a reply, order-of-use or silence instruction, and no prompt line lives in a tool file', () => {
    const root = new URL('../../../', import.meta.url)
    const source = (file: string) => readFileSync(new URL(`packages/core/src/${file}`, root), 'utf8')
    const files = ['learning-tools.ts', 'schedule-tools.ts', 'bot-tools.ts', 'bot-navigation-tools.ts', 'browser-read-batch.ts', 'collection-progress.ts', 'file-work.ts', 'document-tools.ts', 'file-workbook.ts', 'work-calculation.ts']
    const homes = [
      ['work-evidence.ts', 'Plain text, not a selector, script or loading-state name.'],
      ['work-evidence.ts', 'Save a masked picture of the page at a URL'],
    ] as const
    for (const [file, sentence] of homes) expect(source(file), sentence).toContain(sentence)
    const prompt = source('prompt.ts')
    for (const sentence of ['silently', 'use new_bot instead', 'Quote the returned markdownLink', 'Afterwards answer with one bullet line', 'call ask_person before this report', 'End your answer in one line after this tool', 'Keeping is silent']) {
      for (const file of files) expect(source(file), `${file}: ${sentence}`).not.toContain(sentence)
    }
    for (const sentence of ['Keep what will matter later as you go', 'A chore on a website starts', 'offer_study is for', 'For browser evidence:', 'Page deltas replace', 'For a request to collect details', 'Before a final answer after browser work']) expect(prompt).not.toContain(sentence)
    expect(prompt).toContain('press it: the app asks them first')
  })

  it('shared prompt sentences live only in core/prompt.ts; tool-owned rules live with their tools', () => {
    const home = join(REPO, 'packages/core/src/prompt.ts')
    const sources = repoSources(['packages/core/src', 'apps/desktop/src']).filter(([path]) => path !== 'packages/core/src/prompt.ts')
    const sentences = [...readFileSync(home, 'utf8').matchAll(/'((?:[^'\\\n]|\\.){60,})'|`([^`$]{60,})/g)].map(match => (match[1] ?? match[2])!)
    expect(SPEAK_RULE.split('\n').every(clause => readFileSync(home, 'utf8').includes(clause))).toBe(true)
    expect(sentences.some(sentence => whoLine().endsWith(sentence.replaceAll("\\'", "'")))).toBe(true)
    for (const old of ['When the turn says a first line from you is already on screen', 'When the job is done, reply as one message', 'Write to the person in the language of their message', 'Speak to the person directly']) expect(sentences.some(sentence => sentence.includes(lineOf(web0.system, old)))).toBe(false)
    expect(sentences.length).toBeGreaterThan(15)
    const names = /\b(?:const|function)\s+(COLLEAGUE|whoLine|SPEAK_RULE|promptParts|sandboxFact|DESKTOP_TASK_RULE|DESKTOP_GATE_RULE|PLAN_RULE|PLANNED_BROWSER_LINE|PAGE_STEPS_LINE|DESKTOP_SEQUENCE_LINE|TASK_PLAN_LINE|HELPER_PERSONA|HANDED_BACK|sessionRules|personaLines|openSystemLines|conversationLines|resumeLines|skillIndexLines|firstLinePrompt|firstLineNote)\b/
    for (const [path, text] of sources) {
      expect(text, path).not.toMatch(names)
      for (const sentence of sentences) expect(text.includes(sentence), `${path}: ${sentence}`).toBe(false)
    }
  })
})
