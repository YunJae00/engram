import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { createBot, loadBots } from '../src/bots.js'
import type { BotTask } from '../src/bots.js'
import { CHAT_RULE, leadTurn, SETTLES_AT_ONCE } from '../src/lead-turn.js'
import { keepInMindTool } from '../src/learning-tools.js'
import { friendPersona, HELPER_PERSONA, MODEL_TIER, promptFor, sessionRules, SESSION_BASE, SPEAK_RULE, type ModelRole, type Persona, roomLine } from '../src/prompt.js'
import { scheduleTool } from '../src/schedule-tools.js'
import { LEAD_ALWAYS, memberPersona } from '../src/team-hire-tools.js'
import { roomTool, SAYS, teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const REGISTER = 'in 해요체 Korean.'
const src = new URL('../src/', import.meta.url)
const PERSONA: Record<ModelRole, Persona | undefined> = {
  lead: undefined,
  build: undefined,
  hands: undefined,
  chore: undefined,
  teammate: memberPersona({ role: '가람' }),
  helper: HELPER_PERSONA,
  answer: friendPersona({ name: '가람' }, false),
}

it('the room-language line of every kind of session carries the register, and no other text does', () => {
  expect(Object.keys(PERSONA).sort()).toEqual(Object.keys(MODEL_TIER).sort())
  for (const role of Object.keys(MODEL_TIER) as ModelRole[]) {
    const built = promptFor({ task: '온실 창문 여는 시각 알아봐', flags: { desktop: false, tools: [] }, persona: PERSONA[role], context: { language: 'Korean' } })
    expect(built.prompt, role).toContain(REGISTER)
    expect(built.system, role).not.toContain('해요체')
  }
  expect(roomLine('English')).toBe('They write in English: write every sentence, role and brief in English.')
  expect(readdirSync(src).filter(name => name.endsWith('.ts') && readFileSync(new URL(name, src), 'utf8').includes('해요체'))).toEqual(['prompt.ts'])
  expect(SPEAK_RULE).not.toMatch(/\p{Script=Hangul}|register|ending/u)
})

it('the clause for a thing settled at once is built from the one list, in the turn, and the system names none of its tools', () => {
  const menu = ['search_web', ...SETTLES_AT_ONCE, 'assign']
  const turn = promptFor({ task: '온실 물 주는 날 정해줘', flags: { desktop: false, tools: menu } }).prompt
  expect(turn).toContain(`${[...SETTLES_AT_ONCE].join(', ')}: no sentence before, one line after.`)
  for (const name of SETTLES_AT_ONCE) {
    expect(leadTurn([name, 'open_page']), name).toEqual([`${name}: no sentence before, one line after.`, CHAT_RULE])
    expect(LEAD_ALWAYS.has(name), name).toBe(true)
    expect(SAYS.has(name), name).toBe(false)
  }
  expect(leadTurn(['search_web', 'assign'])).toEqual([CHAT_RULE])
  const system = sessionRules({ desktop: false, tools: menu })
  for (const name of SETTLES_AT_ONCE) if (name !== 'team') expect(system, name).not.toMatch(new RegExp(`(?<![\\w-])${name}(?![\\w-])`))
  expect(readdirSync(src).filter(name => name.endsWith('.ts') && /new Set\(\['team', 'room'/.test(readFileSync(new URL(name, src), 'utf8')))).toEqual(['lead-turn.ts'])
})

it('the lead is told how to answer chat beside the task, a part of a job and a friend\'s answer are not, and nothing says it speaks for an app', () => {
  const lead = promptFor({ task: '요즘 날이 참 포근하네', flags: { desktop: false, tools: [] } })
  expect(lead.prompt).toBe(`${CHAT_RULE}\nTask: 요즘 날이 참 포근하네`)
  expect(lead.system).not.toContain(CHAT_RULE)
  for (const persona of [memberPersona({ role: '가람' }), HELPER_PERSONA, friendPersona({ name: '가람' }, true)]) expect(promptFor({ task: '온실 온도 찾기', flags: { desktop: false, tools: [...SETTLES_AT_ONCE] }, persona }).prompt).toBe('Task: 온실 온도 찾기')
  expect(CHAT_RULE).toMatch(/one short sentence, two at most/)
  expect(CHAT_RULE).toMatch(/no question, offer, list or table/)
  for (const text of [SESSION_BASE, SPEAK_RULE, CHAT_RULE]) expect(text).not.toMatch(/for an app/)
  expect(SPEAK_RULE).toContain('For work that takes time, first say what you are doing in one plain sentence of at most 60 characters')
  expect(SPEAK_RULE).toContain('keep and use what you remember without saying so')
  expect(SPEAK_RULE.length + CHAT_RULE.length).toBeLessThanOrEqual(1172)
  expect(readFileSync(new URL('prompt.ts', src), 'utf8').length).toBeLessThanOrEqual(13257)
})

it('no result of a tool that settles at once orders a sentence back', async () => {
  const paths = await initVault(await tmpVaultRoot('colleague-voice'), { git: false })
  await createBot(paths, { name: '물결' })
  const tasks: BotTask[] = []
  const schedule = scheduleTool({ list: async () => tasks, add: async input => { const task = { id: `t${tasks.length + 1}`, ...input }; tasks.push(task); return task }, remove: async () => true, change: async () => false, now: () => new Date(2026, 9, 19, 10, 0) })
  const team = teamTool(paths, () => undefined)
  await team.run({ add: [{ name: '이슬', role: '온실 담당' }, { name: '바람', role: '모종 담당' }] }, { task: '' })
  const members = (await loadBots(paths)).filter(bot => bot.name === '이슬' || bot.name === '바람').map(bot => bot.name)
  const results = [
    await schedule.run({ action: 'add', what: '온실 창문 닫기', time: '18:30', days: [1, 3, 5] }, { task: '' }),
    await schedule.run({ action: 'list' }, { task: '' }),
    await keepInMindTool({ keep: async lines => lines }).run({ kind: 'profile', facts: ['온실은 옥상에 있다'] }, { task: '' }),
    await team.run({ rename: { 이슬: '서리' } }, { task: '' }),
    await roomTool(paths, () => '', () => undefined).run({ create: members }, { task: '' }),
  ]
  for (const result of results) {
    expect(String(result)).not.toMatch(/\b(?:say|tell|reply with|write)\b/i)
    expect(Object.keys(JSON.parse(String(result)) as object)).not.toContain('note')
  }
  expect(JSON.stringify(JSON.parse(String(results[0])).scheduled)).toContain('18:30')
})
