import { promptFor, type Persona, type PromptInput, type SessionFlags } from '../src/prompt.js'

const BASE: SessionFlags = { desktop: false, workflow: false, browser: false, planned: false, pageSteps: false }
export const sessionRules = (flags: SessionFlags): string => promptFor('work', { task: '', flags }).system
export const openRuleLines = (scope: Pick<SessionFlags, 'kind' | 'tools'> = {}): string[] => sessionRules({ ...BASE, ...scope }).split('\n')
export const leadPrompt = (more: Omit<PromptInput, 'task' | 'flags'> = {}): string => promptFor('work', { task: '', flags: BASE, ...more }).prompt

const QUOTED_HANGUL = /["“‘'][^"”’'\n]*\p{Script=Hangul}[^"”’'\n]*["”’']/u
const TOOL_NAME = /\b[a-z]+(?:_[a-z]+)+\b/
export const JUDGED = { carried: true, quoted: undefined, tool: undefined, repeated: [] }
export function judged(rule: string, built: string | Persona): { carried: boolean; quoted?: string; tool?: string; repeated: string[] } {
  if (typeof built !== 'string') built = `${built.who}\n${built.rule}`
  const said = rule.split(/(?<=[.!?;:])\s+/).filter(one => one.length >= 25)
  return { carried: built.includes(rule), quoted: rule.match(QUOTED_HANGUL)?.[0], tool: rule.match(TOOL_NAME)?.[0], repeated: said.filter((one, at) => said.indexOf(one) !== at) }
}
