import { readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runComet, sessionShape, type AgentTool, type Engine, type NativeTools, type PromptContext, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { beginFirstLine, endFirstLine, firstLineReady } from '../src/main/first-line.js'
import { firstLineNote } from './ack-prompt.js'
import { HELPER_PERSONA, PLAN_RULE, promptParts, sandboxFact, SPEAK_RULE, WHO, type SessionFlags } from '../../../packages/core/src/prompt.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { isDesktopTool } from '../../../packages/core/src/desktop-tools.js'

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
const flagsOf = (engineId: string, tools: AgentTool[], options: { lookup?: boolean; native?: NativeTools } = {}): SessionFlags => {
  const names = tools.map(one => one.name), desktop = names.some(isDesktopTool), workflow = desktop || names.some(name => name.startsWith('file_')), browser = !options.lookup && names.includes('open_page')
  return { engineId, desktop, workflow, browser, planned: workflow || browser, pageSteps: names.includes('page_steps'), pageDo: names.includes('page_do'), native: options.native, kind: options.lookup ? 'lookup' : 'work', tools: names }
}
const built = (flags: SessionFlags, persona?: string): string => { const { who, canDo, speak, gates, later } = promptParts(flags, persona); return [who, canDo, speak, gates, ...later].filter(Boolean).join('\n') }

describe('one prompt builder: every role builds its system text from the four parts of the menu it is offered', () => {
  it('lead, lookup, desk, codex, teammate, warm and helper prompts are the four parts of their own menu, and every turn note is data carried in the turn', async () => {
  const out: Record<string, { system: string; prompt: string; persona?: string }> = {}
  const lead = async (name: string, engineId: string, tools: AgentTool[], task: string, options: Parameters<typeof runComet>[2]) => {
    const jobs: ToolSessionJob[] = []
    await runComet({ engine: recorder(engineId, jobs), workdir: { root: '/tmp/w' } as never, tools }, task, { guided: false, ...options })
    out[name] = { system: jobs[0]!.system, prompt: jobs[0]!.prompt, persona: options?.persona }
    expect(jobs[0]!.system, name).toBe(built(flagsOf(engineId, tools, { ...(options?.lookup ? { lookup: true } : {}), ...(options?.native ? { native: options.native } : {}) }), options?.persona))
  }
  const web = ['search_web', 'open_page', 'read_pages', 'search_memory', 'search_chats', 'keep_in_mind', 'schedule', 'offer_study'].map(tool)
  await lead('lead-web', 'claude', web, '엔비디아 오늘 주가 알려줘', { persona: 'You are 지민, a colleague who gets the task done.', memory: 'The person is 민호.', history, onScreen: 'screen text', context: { attachments: 'note one', turn: 'note two' }, resume: 'step 1 done', skills: [{ name: 'stock', description: 'reads a quote' }] })
  await lead('lead-bare', 'claude', [], '안녕하세요', {})
  await lead('lead-lookup', 'claude', web.slice(0, 3), '도쿄 날씨', { lookup: true, persona: 'You are 서연.' })
  const desk = ['file_read', 'file_read_package', 'file_edit_package', 'file_move', 'file_create_workbook', 'app_read', 'open_app', 'page_do', 'page_steps', 'assign', 'open_page'].map(tool)
  await lead('lead-desk', 'claude', desk, 'fixtures 정리해줘', { native: native({ workspace: '/vault/workspace', mode: 'once' }), history })
  await lead('lead-codex', 'codex', desk.slice(0, 5), '보고서 고쳐줘', { native: native({ mode: 'each' }) })
  await lead('teammate', 'claude', web.slice(0, 3), '서울 날씨 찾아줘', { role: 'deep', persona: 'You are 도윤, on the team. Bring back what you found.', lookup: true, session: 'member-1' })
  expect(sessionShape({ engine: { id: 'claude' } as Engine, tools: desk }, { native: native({ workspace: '/vault/workspace', mode: 'once' }) }).system).toBe(out['lead-desk']!.system)
  expect(sessionShape({ engine: { id: 'codex' } as Engine, tools: web }).system).toBe(built(flagsOf('codex', web)))

  const helperJobs: ToolSessionJob[] = []
  await lookAsHelper({ channel: 'bot-1', engine: recorder('claude', helperJobs), workdir: { root: '/tmp/w' } as never, guided: false, toolsFor: async () => web, onStep: () => {} }, '동네 도서관 휴관일', 0)
  const helperTools = web.filter(one => helperJobs[0]!.tools.some(offered => offered.name === one.name))
  expect(helperJobs[0]!.system).toBe(built(flagsOf('claude', helperTools, { lookup: true }), HELPER_PERSONA))
  expect(helperJobs[0]!.prompt).toContain(HELPER_PERSONA)
  expect(helperJobs[0]!.tools.some(tool => tool.name === 'collect_results')).toBe(false)

  for (const [name, job] of Object.entries(out)) {
    expect(job.system.split('\n')[0] === WHO, name).toBe(!job.persona)
    expect(job.system.split(SPEAK_RULE).length - 1, name).toBe(1)
  }
  for (const part of ['You are 지민, a colleague who gets the task done.', 'The person is 민호.', 'screen text', 'note one', 'note two', 'step 1 done', '- stock: reads a quote', 'Task: 엔비디아 오늘 주가 알려줘']) expect(out['lead-web']!.prompt).toContain(part)
  expect(out['lead-web']!.system).not.toMatch(/지민|민호|screen text|note one|step 1 done/)
  expect(out['lead-desk']!.system).toContain('hand work to teammates')
  expect(out['lead-desk']!.system).not.toMatch(/hire_members|review_member/)
  expect(out['lead-codex']!.system).toContain(sandboxFact(flagsOf('codex', desk.slice(0, 5), { native: native({ mode: 'each' }) })))
  expect(out['lead-desk']!.system).not.toContain(sandboxFact(flagsOf('codex', desk, { native: native() })))

  const quiet = new AbortController()
  let resolve: (line: string) => void = () => {}
  const engine = { id: 'claude', quick: () => new Promise<{ text: string; handOff: string }>(done => { resolve = line => done({ text: line, handOff: '날씨' }) }) } as unknown as Engine
  beginFirstLine({ channel: 'bot-a', message: '날씨 봐줘', korean: true, interactive: true, studying: false, limited: false, secret: false, engine: async () => engine, workdir: { root: '/tmp/w' } as never, signal: quiet.signal, show: () => {} })
  await new Promise(done => setTimeout(done, 20))
  const pending = firstLineNote('bot-a')
  firstLineReady('bot-a')
  resolve('날씨 확인할게요.')
  await new Promise(done => setTimeout(done, 20))
  const shown = firstLineNote('bot-a')
  endFirstLine('bot-a')
  expect(pending).not.toBe('')
  expect(pending).not.toMatch(/greet|restate|Do not|Write nothing/i)
  expect(shown).toContain(JSON.stringify('날씨 확인할게요.'))
  expect(shown).not.toMatch(/greet|restate|Do not|Write nothing/i)
  expect(firstLineNote('bot-a')).toBe('')

  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-26T09:00:00+09:00'))
  const pieces = { company: 'company note', handedBack: '지민: 서울 맑음', attachments: 'attached a.md', recovery: 'recovery note', turn: 'turn note', team: 'team note', outputs: 'outputs note' }
  for (const [name, context] of [['context-full', { ...pieces, plan: true }], ['context-some', { handedBack: '서연: 부산 흐림', team: 'team note' }], ['context-none', {}]] as [string, PromptContext][]) {
    const jobs: ToolSessionJob[] = []
    const dir = await mkdtemp(join(tmpdir(), 'prompt-builder-'))
    scratch.push(dir)
    const world = await openWorld(dir, recorder('mock', jobs))
    await answer(world, '날씨 정리해줘', { tools: web.slice(0, 2), context: () => context })
    const job = jobs[0]!
    expect(job.system, name).toBe(built(flagsOf('mock', job.tools.filter(one => one.name !== 'collect_results') as AgentTool[])))
    for (const value of Object.values(context).filter((value): value is string => typeof value === 'string')) {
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
    const files = ['learning-tools.ts', 'schedule-tools.ts', 'comet-tools.ts', 'study.ts', 'comet-navigation-tools.ts', 'browser-read-batch.ts', 'collection-progress.ts', 'file-work.ts', 'document-tools.ts', 'file-workbook.ts', 'work-calculation.ts']
    const homes = [
      ['work-evidence.ts', 'Ready is literal visible text'],
      ['work-evidence.ts', 'Open the requested URL itself. Save a reviewed'],
    ] as const
    for (const [file, sentence] of homes) expect(source(file), sentence).toContain(sentence)
    const prompt = source('prompt.ts')
    for (const sentence of ['silently', 'use new_bot instead', 'Quote the returned markdownLink', 'Afterwards answer with one bullet line', 'call ask_person before this report', 'End your answer in one line after this tool', 'Keeping is silent']) {
      for (const file of files) expect(source(file), `${file}: ${sentence}`).not.toContain(sentence)
    }
    for (const sentence of ['Keep what will matter later as you go', 'A chore on a website starts', 'offer_study is for', 'For browser evidence:', 'Page deltas replace', 'For a request to collect details', 'Before a final answer after browser work']) expect(prompt).not.toContain(sentence)
    expect(prompt).toContain('A control that would submit, save, send or buy is pressed like any other')
  })

  it('shared prompt sentences live only in core/prompt.ts; tool-owned rules live with their tools', () => {
    const root = new URL('../../../', import.meta.url)
    const home = new URL('packages/core/src/prompt.ts', root).pathname
    const sources = ['packages/core/src', 'apps/desktop/src'].flatMap(dir => readdirSync(new URL(dir, root), { recursive: true, encoding: 'utf8' }).filter(name => /\.tsx?$/.test(name)).map(name => new URL(`${dir}/${name}`, root).pathname)).filter(path => path !== home)
    const sentences = [...readFileSync(home, 'utf8').matchAll(/'((?:[^'\\\n]|\\.){60,})'|`([^`$]{60,})/g)].map(match => (match[1] ?? match[2])!)
    expect(SPEAK_RULE.split(/(?<=\.) /).every(clause => readFileSync(home, 'utf8').includes(clause))).toBe(true)
    expect(sentences.some(sentence => sentence.replaceAll("\\'", "'").includes(WHO))).toBe(true)
    for (const old of ['When the turn says a first line from you is already on screen', 'When the job is done, reply as one message', 'Write to the person in the language of their message', 'Speak to the person directly']) expect(sentences.some(sentence => sentence.includes(lineOf(web0.system, old)))).toBe(false)
    expect(sentences.length).toBeGreaterThan(20)
    const names = /\b(?:const|function)\s+(WHO|SPEAK_RULE|promptParts|sandboxFact|DESKTOP_TASK_RULE|DESKTOP_GATE_RULE|PLAN_RULE|PLANNED_BROWSER_LINE|PAGE_DO_LINE|PAGE_STEPS_LINE|DESKTOP_SEQUENCE_LINE|TASK_PLAN_LINE|HELPER_PERSONA|HANDED_BACK|sessionRules|personaLines|openSystemLines|conversationLines|resumeLines|skillIndexLines|firstLinePrompt|firstLineNote)\b/
    for (const path of sources) {
      const text = readFileSync(path, 'utf8')
      expect(text, path).not.toMatch(names)
      for (const sentence of sentences) expect(text.includes(sentence), `${path}: ${sentence}`).toBe(false)
    }
  })
})
