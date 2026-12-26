import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { promptFor, SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { JUDGED, judged, openRuleLines } from '../../../packages/core/test/rules.js'
import { ko } from '../src/renderer/src/i18n-ko.js'
import { errorLine } from '../src/renderer/src/components/ErrorAnswer.js'
import { activityLabel, stepLabel } from '../src/renderer/src/lib/pendingStatus.js'
import { displayTaskAnswer, threadT } from '../src/renderer/src/lib/threadLang.js'
import { GROUP_KO, KO, KO_WORDS, WORK_KO } from '../src/renderer/src/lib/threadLangKo.js'
import { englishFaults, jargonFaults, registerFaults } from '../scripts/reply-checks.mts'

const jargon = (text: string): string[] => [...jargonFaults(text), ...englishFaults(text)]
const register = (text: string): string[] => registerFaults(text)

function strings(value: unknown, sample: unknown[] = ['보고서.docx', 2]): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'function') { const fn = value as (...args: unknown[]) => unknown; return strings(fn(...sample.slice(0, Math.max(1, fn.length))), sample) }
  if (Array.isArray(value)) return value.flatMap(one => strings(one, sample))
  if (value && typeof value === 'object') return Object.values(value).flatMap(one => strings(one, sample))
  return []
}

function toolNames(): string[] {
  const found = new Set<string>()
  for (const dir of ['packages/core/src', 'apps/desktop/src/main']) for (const file of readdirSync(resolve(dir))) {
    if (!file.endsWith('.ts')) continue
    for (const hit of readFileSync(join(resolve(dir), file), 'utf8').matchAll(/\bname: '([a-z][a-z_]+)'/g)) found.add(hit[1]!)
  }
  return [...found]
}

describe('fixed copy a person reads in a conversation', () => {
  it('has no jargon, English run or ending outside the -요 form in any Korean conversation string', () => {
    const tables = { KO, KO_WORDS, WORK_KO, GROUP_KO }
    for (const [table, value] of Object.entries(tables)) for (const text of strings(value)) expect([...jargon(text), ...register(text)], `${table}: ${text}`).toEqual([])
  })

  it('says every state of work handed over or asked in the same 해요 form, and never calls a person the owner', () => {
    const states = Object.entries(ko).filter(([key]) => /^(sent|heard)\.|^request\.(done|nothing)$/.test(key) && !['sent.helper', 'sent.passed', 'sent.queued', 'sent.running', 'sent.friendBot', 'heard.from'].includes(key))
    expect([ko['sent.queued'], ko['sent.running']]).toEqual(['기다리는 중', '하는 중'])
    expect(states.length).toBeGreaterThan(18)
    for (const [key, value] of states) expect(value, key).toMatch(/요$/)
    const causes = Object.entries(ko).filter(([key]) => key.startsWith('cause.'))
    expect(causes).toHaveLength(6)
    for (const [key, value] of causes) expect(value, key).toMatch(/요\.$/)
    expect(new Set(causes.map(([, value]) => value)).size).toBe(6)
    for (const [key, value] of [...Object.entries(ko), ...Object.entries(WORK_KO)]) expect(value, key).not.toEqual(expect.stringContaining('주인'))
  })

  it('says every step in plain Korean, also one nobody wrote a line for', () => {
    const t = threadT('ko'), tools = toolNames()
    expect(tools.length).toBeGreaterThan(60)
    for (const tool of [...tools, 'Bash', 'Read', 'Grep', 'Glob', 'made_up_tool']) {
      const arg = /^(Read|Write|Edit|MultiEdit|Glob|Grep|Bash|file_|artifact_read)/.test(tool) ? '/Users/kim/vault/workspace/tasks/bot-ab12cd34/보고서.docx' : '보고서'
      for (const line of [`${tool}: ${arg}`, `${tool}: `]) {
        const status = stepLabel(t, line)
        expect(jargon(status), `${tool} → ${status}`).toEqual([])
        expect(status, tool).toMatch(/[가-힣]/)
        expect(status, tool).not.toContain(tool)
        expect(activityLabel(t, [line]), `${tool} live line`).toBe(status)
      }
    }
    expect(stepLabel(t, 'made_up_tool: x')).toBe('일하는 중')
    expect(activityLabel(t, [])).toBe('생각하는 중')
    expect(stepLabel(t, 'search_memory: 민호')).not.toMatch(/기억|메모리/)
  })

  it('turns any failure into one human line that says what to do next', () => {
    const raw = ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"model: claude-sonnet-4 not found"}}', 'TypeError: Cannot read properties of undefined (reading \'x\')\n    at run (/Users/kim/app/main.js:12:3)', '[claude] {"type":"error","error":{"message":"overloaded_error"}}', 'ECONNRESET', 'spawn ENOENT', '']
    for (const text of raw) for (const kind of [undefined, 'outage']) {
      const { line } = errorLine(text, kind, 'ko')
      expect(jargon(line), line).toEqual([])
      expect(line).toMatch(/[가-힣]/)
      expect(line).toMatch(/보내 주세요|말씀해 주시면/)
      expect(line.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(2)
      expect(line).not.toMatch(/[A-Za-z]{4,}/)
    }
  })

  it('says a model-facing stop note for the person instead of showing it', () => {
    const stop = 'Not verified as complete.\n\nThe last batch stopped before all pages were read. Inspect the current state and continue only unfinished reads.'
    expect(displayTaskAnswer(`${stop}\n\nUnverified response:\n엔비디아 주가는 162.85달러예요.`, 'ko')).toBe('엔비디아 주가는 162.85달러예요.')
    const shown = displayTaskAnswer(stop, 'ko')
    expect(shown).toContain('몇 군데는 끝까지 읽지 못했어요.')
    expect(shown).not.toMatch(/[A-Za-z]{4,}/)
  })

  it('keeps English notes the model made to itself out of a Korean thread', () => {
    const ko = threadT('ko'), live = (line: string) => activityLabel(ko, [line])
    expect(live('said: Now I have solid sources for all 5 items.')).toBe('일하는 중')
    expect(live('said: 확인했어요. Searching the web for results')).toBe('일하는 중')
    expect(live('said: 서울·부산 날씨는 정리했어요.')).toBe('일하는 중')
    expect(live('said: `npm run build`로 돌렸고 [Naver Finance stock quote page today](https://finance.naver.com)도 봤어요.')).toBe('일하는 중')
    expect(activityLabel(threadT('en'), ['said: Now I have solid sources for all 5 items.'])).toBe('Working')
  })
})

describe('how the bot is told to talk', () => {
  it('gives every turn the coworker rule: register, no jargon, memory of the thread, decisions, one next step, team voice, small talk', () => {
    expect(openRuleLines().join('\n')).toContain(SPEAK_RULE)
    for (const kind of ['short', 'lookup', 'work'] as const) expect(openRuleLines({ kind, tools: [] }).join('\n')).toContain(SPEAK_RULE)
      expect(judged(SPEAK_RULE, openRuleLines().join('\n'))).toEqual(JUDGED)
    expect(SPEAK_RULE.match(/"[^"]+"/g)).toBeNull()
  })

  it('asks the lead to name each teammate it speaks of, so two people asked about by name are never folded into one word for both', () => {
    expect(SPEAK_RULE).toMatch(/teammates go by name\./)
    expect(SPEAK_RULE).not.toMatch(/who did what/)
  })

  it('leaves the first line to the lead itself, answer first and never the message said back, with the register on the room\'s language line and no second prompt that echoes the request', () => {
    expect(promptFor({ task: '애플 주식 지금 얼마야', flags: { desktop: false, tools: ['search_web'] }, context: { language: 'Korean' } }).prompt).toContain('in 해요체 Korean.')
    expect(SPEAK_RULE).toMatch(/never their message said back/)
    expect(SPEAK_RULE).toMatch(/Answer first, with no preface or recap/)
    const lead = promptFor({ task: '애플 주식 지금 얼마야', flags: { desktop: false, tools: ['search_web'] } })
    expect(lead.system).toContain(SPEAK_RULE)
    expect(lead.system.replace(SPEAK_RULE, '')).not.toMatch(/"[^"]*[가-힣][^"]*"/)
  })

  it('answers a greeting, a thanks or a one-step question through the same one lead prompt as any work, whatever the wording', () => {
    const flags = { desktop: false, tools: ['search_web'] }
    const systems = ['오후도 힘내요', '덕분에 살았어요', '광년은 몇 킬로미터야?', '애플 주식 지금 얼마야'].map(said => {
      const lead = promptFor({ task: said, flags })
      expect(lead.prompt).toContain(said)
      return lead.system
    })
    expect(new Set(systems).size).toBe(1)
  })

  it('has no host-written safety line anywhere in the product', () => {
    const main = resolve(__dirname, '../src/main')
    expect(readdirSync(main)).not.toContain('first-line.ts')
    for (const file of readdirSync(main).filter(name => name.endsWith('.ts'))) expect(readFileSync(join(main, file), 'utf8'), file).not.toMatch(/SAFETY_LINE|바로 확인해 볼게요/)
  })
})
