import { expect, test, vi } from 'vitest'
import { ALWAYS_ON_MENU, pickTools } from '../src/agent-prompt.js'
import { loadBotMemory, recordFacts } from '../src/bot-memory.js'
import { addBotTask, createBot, loadArchivedBots, loadBots, updateBot } from '../src/bots.js'
import { voiceOf, workOf } from '../src/company-tools.js'
import { teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const HANGUL = /[가-힣]/

async function team() {
  const paths = await initVault(await tmpVaultRoot('team-tools'), { git: false })
  const own = await updateBot(paths, (await createBot(paths, { name: '항구' })).id, { primary: true })
  await addBotTask(paths, own.id, { name: 'tides', goal: 'Sum up the tides', schedule: { days: [1, 2, 3, 4, 5], hour: 8, minute: 0 } })
  const before = (await loadBots(paths))[0]!.tasks
  const changed = vi.fn()
  const tool = teamTool(paths, changed)
  const run = async (args: Record<string, unknown>) => JSON.parse(await tool.run(args, { task: '' }) as string) as Record<string, unknown>
  const named = async (name: string) => (await loadBots(paths)).find(bot => bot.name === name)
  return { paths, own, before, changed, tool, run, named }
}

test('one call adds two plain teammates side by side and returns the change as facts with no sentence for the person', async () => {
  const { run, named, changed, own, before, tool } = await team()
  expect(tool.closes).toBeUndefined()
  expect(tool.description.length).toBeLessThanOrEqual(220)
  const out = await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }, { name: '바다', role: '숙소 담당', how: '가격과 위치를 표로 비교한다' }] })
  expect(out).toEqual({ changed: true, added: [{ name: '하늘', role: '배편 시간표 담당' }, { name: '바다', role: '숙소 담당' }] })
  expect(JSON.stringify(Object.keys(out))).not.toMatch(HANGUL)
  expect(await named('하늘')).toMatchObject({ label: '배편 시간표 담당' })
  expect(workOf((await named('하늘'))!.purpose)).toBe('배편 시간표 담당')
  expect(workOf((await named('바다'))!.purpose)).toBe('가격과 위치를 표로 비교한다')
  expect(voiceOf((await named('하늘'))!)).toBeTruthy()
  expect(voiceOf((await named('하늘'))!)).not.toBe(voiceOf((await named('바다'))!))
  expect((await named('하늘'))!.primary).toBeUndefined()
  expect((await named('항구'))!.tasks).toEqual(before)
  expect(own.primary).toBe(true)
  expect(changed).toHaveBeenCalledTimes(1)
})

test('a rename keeps the teammate, their memory and their way of speaking; a removed teammate is kept and comes back whole', async () => {
  const { paths, run, named } = await team()
  await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }] })
  const sky = (await named('하늘'))!
  await recordFacts(paths, sky.id, ['목포 배편은 아침 7시가 첫 배'])
  expect(await run({ rename: [{ who: '하늘', name: '노을', how: '짧게 핵심만 말한다' }] })).toEqual({ changed: true, changedTeammates: [{ was: '하늘', name: '노을', how: true }] })
  const dusk = (await named('노을'))!
  expect(dusk.id).toBe(sky.id)
  expect(workOf(dusk.purpose)).toBe('짧게 핵심만 말한다')
  expect(voiceOf(dusk)).toBe(voiceOf(sky))
  expect((await loadBotMemory(paths, sky.id)).facts.map(f => f.text).join('\n')).toContain('7시')
  expect(await run({ remove: ['노을'] })).toEqual({ changed: true, removed: ['노을'] })
  expect(await named('노을')).toBeUndefined()
  expect((await loadArchivedBots(paths)).map(bot => bot.id)).toContain(sky.id)
  expect(await run({ restore: ['노을'] })).toEqual({ changed: true, restored: ['노을'] })
  expect((await named('노을'))!.id).toBe(sky.id)
  expect(await run({ remove: ['노을'] })).toEqual({ changed: true, removed: ['노을'] })
  expect(await run({ add: [{ name: '노을', role: '날씨 담당' }] })).toEqual({ changed: true, added: [{ name: '노을', role: '날씨 담당', cameBack: true }] })
  expect(await named('노을')).toMatchObject({ id: sky.id, label: '날씨 담당' })
})

test('a taken name, an unknown name and the person\'s own bot are refused as facts and nothing changes', async () => {
  const { paths, run, named, changed } = await team()
  await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }] })
  changed.mockClear()
  const before = await loadBots(paths)
  const out = await run({ add: [{ name: '하늘', role: '날씨 담당' }, { name: '구름', role: '지도 담당' }], rename: [{ who: '별', name: '달' }], remove: ['항구'] })
  expect(out['changed']).toBe(false)
  expect((out['refused'] as { who: string; reason: string }[]).map(one => one.who).sort()).toEqual(['별', '하늘', '항구'].sort())
  expect((out['refused'] as { reason: string }[]).every(one => !HANGUL.test(one.reason))).toBe(true)
  expect(await named('구름')).toBeUndefined()
  expect(await loadBots(paths)).toEqual(before)
  expect(changed).not.toHaveBeenCalled()
  await expect(run({})).rejects.toThrow('nothing to do')
})

test('the text-step fallback menu keeps no roster tool always on, so its extra tools shrink by the one new_bot took', () => {
  const tools = ['search_memory', 'read_note', 'find_procedure', 'open_skill', 'propose_note', 'search_web', 'schedule', 'team']
    .map(name => ({ name, description: name, argsSchema: { type: 'object' }, run: async () => '' }))
  expect(ALWAYS_ON_MENU).not.toContain('team')
  expect(ALWAYS_ON_MENU).not.toContain('new_bot')
  expect(pickTools(tools, []).map(t => t.name)).toEqual(['search_memory', 'propose_note', 'search_web', 'open_skill', 'find_procedure'])
})

test('how a teammate speaks is its own argument: changing it keeps their work, and changing their work keeps their voice', async () => {
  const { run, named } = await team()
  await run({ add: [{ name: '등대', role: '야간 운항 담당', how: '결항 공지를 먼저 확인한다' }] })
  expect(await run({ rename: [{ who: '등대', voice: '느긋하고 다정하게' }] })).toEqual({ changed: true, changedTeammates: [{ was: '등대', voice: true }] })
  const calm = (await named('등대'))!
  expect(voiceOf(calm)).toBe('느긋하고 다정하게')
  expect(workOf(calm.purpose)).toBe('결항 공지를 먼저 확인한다')
  await run({ rename: [{ who: '등대', how: '운항 시간표를 표로 정리한다' }] })
  const after = (await named('등대'))!
  expect(voiceOf(after)).toBe('느긋하고 다정하게')
  expect(workOf(after.purpose)).toBe('운항 시간표를 표로 정리한다')
  await run({ add: [{ name: '파도', role: '날씨 담당', voice: '짧고 또렷하게' }] })
  expect(voiceOf((await named('파도'))!)).toBe('짧고 또렷하게')
})
