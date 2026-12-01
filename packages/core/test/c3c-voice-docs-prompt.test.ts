import { expect, it } from 'vitest'
import { leadPrompt, openRuleLines } from './rules.js'
import { sessionRules } from './rules.js'
import { promptParts, SPEAK_RULE, TEAM_LEAD_RULE } from '../src/prompt.js'
import { documentTools } from '../src/document-tools.js'
import { DOCUMENT_CHECK_RULE } from '../src/office-verification.js'

const flags = { engineId: 'claude', desktop: false, workflow: true, browser: false, planned: true, pageSteps: false, native: { cwd: '/vault/workspace/tasks/bot-1', mode: 'auto', workspace: '/vault/workspace' } as never }
const rules = sessionRules(flags)

it('asks for nothing before the first tool call once the host has shown a first line', () => {
  expect(rules).not.toContain('Before the first tool call, say')
  expect(leadPrompt({ context: { firstLine: { shown: '세 도시 날씨 볼게요.' } } })).toContain('"세 도시 날씨 볼게요."')
  expect(rules).not.toMatch(/first line/)
  expect(leadPrompt({ context: { firstLine: { shown: '세 도시 날씨 볼게요.' } } })).not.toMatch(/write nothing before your first tool call/)
  expect(openRuleLines()).toContain(SPEAK_RULE)
})

it('says the first line once in the work rules, and never on a turn that does no work', () => {
  const count = (text: string, part: string) => text.split(part).length - 1
  for (const text of [rules, openRuleLines().join('\n'), sessionRules({ engineId: 'claude', desktop: false, workflow: false, browser: false, planned: false, pageSteps: false })]) {
    expect(text).toContain(SPEAK_RULE)
    expect(count(text, 'first line')).toBe(0)
    expect(count(text, 'restates the job')).toBe(0)
  }
  expect(leadPrompt({ context: { firstLine: { pending: true } } })).not.toBe(leadPrompt())
  expect(count(openRuleLines({ kind: 'lookup' }).join('\n'), 'restates the job')).toBe(0)
})

it('asks for no caveat about a check nobody asked for', () => {
  expect(DOCUMENT_CHECK_RULE).not.toContain('say in one line what was not checked')
  expect(DOCUMENT_CHECK_RULE).toContain('never mention a check nobody asked for')
  expect(rules).not.toContain(DOCUMENT_CHECK_RULE)
  expect(rules).not.toMatch(/never mention that Word, Excel or PowerPoint was not opened/)
  expect(rules).not.toContain('only if part of the ask was not done or could not be confirmed')
  expect(rules).not.toMatch(/A part truly missing gets one calm clause/)
  expect(rules).toContain(SPEAK_RULE)
  expect(rules).not.toMatch(/Never say what you did not do or check unless asked/)
  expect(rules).not.toContain('파일 링크')
  const tools = documentTools(async () => { throw new Error('unused') }, async () => { throw new Error('unused') })
  const said = JSON.stringify(tools.map(tool => tool.description)) + readSource()
  expect(said).not.toContain('not proof of visual layout')
  expect(said).not.toContain('or prove layout')
})
const readSource = (): string => documentTools.toString()

it('gives one fact as one sentence, adds nothing the source lacks, answers a short note in the chat and closes a file job with one offer', () => {
  expect(rules).not.toMatch(/A one-fact ask, also from a file, gets one sentence/)
  expect(rules).not.toMatch(/no added item, number, owner, date or question/)
  expect(rules).not.toMatch(/A summary or tidy-up of a short note is answered in the chat/)
  expect(rules).not.toMatch(/After a file job, say in a few words what you chose/)
  expect(rules).not.toMatch(/ends with exactly one short offer line/)
  expect(rules).toContain(promptParts(flags).speak)
  expect(rules).not.toMatch(/No offer after a correction, a simple fact/)
  expect(rules).not.toMatch(/no earlier reply ended with an offer/)
  expect(TEAM_LEAD_RULE).toContain('call report_result_check on it when that tool is offered')
  expect(rules).toContain(promptParts(flags).canDo)
})
