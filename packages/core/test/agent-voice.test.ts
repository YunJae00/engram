import { describe, expect, it } from 'vitest'
import { botTools } from '../src/bot-tools.js'
import { stepPrompt, wrapUpPrompt } from '../src/agent-prompt.js'
import { promptFor, promptParts, skillIndexLines, SPEAK_RULE } from '../src/prompt.js'

const BASE = { engineId: 'claude', desktop: false }
import { openRuleLines } from './rules.js'
import { sessionRules } from './rules.js'

describe('a bot speaks to the person, not about them', () => {
  it('the open rules ask for direct, first-person progress lines and forbid third-person narration', () => {
    const rule = openRuleLines().join('\n').includes(SPEAK_RULE) ? SPEAK_RULE : undefined
    expect(rule).toBeDefined()
    expect(rule).toBe(promptParts(BASE).speak)
    expect(openRuleLines().join('\n')).not.toMatch(/never about them in the third person/)
    expect(rule).not.toContain('사용자가')
    expect(rule).not.toContain('The user said')
  })

  it('one rule keeps tool names out of what the person reads, and a figure off a results page is linked to that results page', () => {
    const lines = openRuleLines()
    expect(lines.filter(line => line.includes('no tool or function names'))).toEqual([])
    expect(lines.some(line => line.startsWith('Never name internal tools'))).toBe(false)
    const prompt = lines.join('\n')
    expect(prompt).not.toContain('never a results address')
    expect(prompt).not.toContain("a results page's figure to its address")
    expect(prompt).toContain(SPEAK_RULE)
  })
})

describe('a bot describes its work in plain words of the thread language', () => {
  const guided = [stepPrompt('문서 고쳐줘', [], []), wrapUpPrompt('문서 고쳐줘', [], [])]
  const open = [openRuleLines().join('\n'), stepPrompt('fix the doc', [], [], undefined, undefined, undefined, false), wrapUpPrompt('fix the doc', [], [])]

  it('asks non-English threads for plain words without English jargon or file internals', () => {
    for (const prompt of [...guided, ...open]) expect(prompt).not.toMatch(/In a language other than English/)
    for (const prompt of [...guided, ...open]) expect(prompt).not.toMatch(/say what you do in plain everyday words/)
    for (const prompt of [...guided, ...open]) expect(prompt).not.toMatch(/not technical terms or file internals/)
    for (const prompt of [...guided, ...open]) expect(prompt).not.toContain('zip/unzip')
    expect(openRuleLines().join('\n')).not.toContain('바꿀 곳이 한 군데인 걸 확인했어요. 바꿔서 저장할게요.')
  })

  it('leaves English threads unchanged', () => {
    expect(promptParts({ ...BASE, kind: 'lookup' }).speak).toBe(SPEAK_RULE)
    expect(SPEAK_RULE).not.toMatch(/plain English/)
  })

  it('reaches guided and open step and wrap-up prompts alike', () => {
    for (const prompt of [...guided, ...open]) expect(prompt).toContain(SPEAK_RULE)
  })
})

describe('a bot sounds like a coworker who commits to the job', () => {
  const system = sessionRules({ desktop: false })
  const prompts = [system, openRuleLines().join('\n'), stepPrompt('t', [], [], undefined, undefined, undefined, false), wrapUpPrompt('t', [], [])]

  it('carries every voice rule into the session system prompt and open prompts', () => {
    for (const prompt of prompts) for (const rule of [SPEAK_RULE]) expect(prompt).toContain(rule)
  })

  it('opens with the job and its outcome, and a build step is told the first line already sent', () => {
    expect(promptFor({ task: 't', flags: BASE, context: { build: { what: 'deck', said: '발표 자료 만들게요.', heard: [] } } }).prompt).toContain('"발표 자료 만들게요."')
    expect(openRuleLines().join('\n')).not.toContain('세 도시 날씨 조사해서 PDF로 정리해줄게요.')
    expect(openRuleLines().join('\n')).not.toMatch(/not a step or what you will look at first/)
  })

  it('reports milestones and failed routes only, never internal checks', () => {
    expect(openRuleLines().join('\n')).not.toMatch(/Then a line only for a finished part/)
    expect(openRuleLines().join('\n')).not.toMatch(/Never narrate looking in memory/)
    for (const prompt of prompts) expect(prompt).toContain(SPEAK_RULE)
  })

  it('skips a saved way or skill that does not fit without a word', () => {
    expect(botTools({ paths: {} as never, retrieve: async () => [] }).find(tool => tool.name === 'find_procedure')!.description).not.toMatch(/silently/)
    expect(skillIndexLines([{ name: 'weather', description: 'd' }]).join('\n')).toContain('pass over one that does not fit without a word')
    expect(skillIndexLines([{ name: 'weather', description: 'd' }], ['search_web', 'find_skills'])).toEqual(['No skill is preloaded; find_skills can look for a saved how-to for this kind of task.'])
    expect(skillIndexLines([{ name: 'weather', description: 'd' }], ['search_web'])).toEqual([])
  })

  it('never researches Openus or other agent products on the web', () => {
    expect(openRuleLines().join('\n')).not.toMatch(/Never search the web for Openus/)
    expect(openRuleLines().join('\n')).not.toContain('AgentX')
  })

  it('goes down a source ladder that ends in a partial answer, never a plan', () => {
    expect(openRuleLines().join('\n')).not.toMatch(/the ladder: official source/)
    expect(openRuleLines().join('\n')).not.toMatch(/If a page or search fails, is empty, blocked or cut short/)
    expect(openRuleLines().join('\n')).not.toMatch(/verify only unsettled claims/)
    expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
  })

  it('uses a record selector as navigation when an inventory has no detail links', () => {
    const job = promptFor({ task: '창고 페이지에서 품목별 재고 수량을 모아줘', flags: { desktop: false, tools: ['open_page', 'read_open_page', 'choose', 'press', 'read_pages'] } })
    expect(job.prompt).toContain('창고 페이지에서 품목별 재고 수량을 모아줘')
    expect(job.system).toContain('fill in and press through web pages')
    expect(job.system).not.toMatch(/page_steps|page_each/)
    expect(job.system).toContain(promptParts({ ...BASE, tools: ['open_page', 'read_open_page', 'choose', 'press', 'read_pages'] }).canDo)
  })

  it('leads the final answer with the result, guided path included', () => {
    for (const prompt of prompts.slice(0, 2)) expect(prompt).toContain(SPEAK_RULE)
    for (const prompt of prompts.slice(0, 2)) expect(prompt).not.toMatch(/reply as one short message in markdown with no blank line/)
    expect(wrapUpPrompt('t', [], [])).toContain('Answer from what is under "Done so far"; say plainly what is missing.')
  })

  it('drops the tool-preface line and keeps only the negated check example', () => {
    const speak = openRuleLines().join('\n').includes(SPEAK_RULE) ? SPEAK_RULE : undefined
    expect(speak).not.toContain('확인해볼게요')
    for (const prompt of prompts) {
      expect(prompt).not.toContain('a line before using a tool')
      expect(prompt).not.toContain('which is optional')
      expect(prompt.split('확인해볼게요').length - 1).toBe(0)
    }
    expect(openRuleLines().join('\n')).not.toMatch(/say nothing about checking/)
  })

  it('keeps a single third-person rule', () => {
    expect(openRuleLines().join('\n').split(SPEAK_RULE)).toHaveLength(2)
  })

  it('drafts a self-contained ask straight from what was given, without announcing a notes search', () => {
    expect(openRuleLines().join('\n')).not.toMatch(/A self-contained ask \(drafting, translating, summarizing what they gave\)/)
    expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
    expect(openRuleLines().join('\n')).not.toContain('"지난번"')
  })
})
