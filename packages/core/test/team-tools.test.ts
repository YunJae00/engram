import { expect, test, vi } from 'vitest'
import { ALWAYS_ON_MENU, pickTools } from '../src/agent-prompt.js'
import { loadBotMemory, recordFacts } from '../src/bot-memory.js'
import { addBotTask, createBot, loadArchivedBots, loadBots, updateBot } from '../src/bots.js'
import { TEAM_MEMORY, teamContext, voiceOf, workOf } from '../src/company-tools.js'
import { enqueue } from '../src/bot-inbox.js'
import { addsWithWork, teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import type { AgentTool } from '../src/agent-loop.js'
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
  expect(voiceOf((await named('하늘'))!)).toBeUndefined()
  expect(voiceOf((await named('바다'))!)).toBeUndefined()
  expect((await named('하늘'))!.primary).toBeUndefined()
  expect((await named('항구'))!.tasks).toEqual(before)
  expect(own.primary).toBe(true)
  expect(changed).toHaveBeenCalledTimes(1)
})

test('a rename keeps the teammate, their memory and their way of speaking; a removed teammate is kept and comes back whole', async () => {
  const { paths, run, named } = await team()
  await run({ add: [{ name: '하늘', role: '배편 시간표 담당' }] })
  const haneul = (await named('하늘'))!
  await recordFacts(paths, haneul.id, ['목포 배편은 아침 7시가 첫 배'])
  expect(await run({ rename: [{ who: '하늘', name: '노을', how: '짧게 핵심만 말한다' }] })).toEqual({ changed: true, changedTeammates: [{ was: '하늘', name: '노을', how: true }] })
  const dusk = (await named('노을'))!
  expect(dusk.id).toBe(haneul.id)
  expect(workOf(dusk.purpose)).toBe('짧게 핵심만 말한다')
  expect(voiceOf(dusk)).toBe(voiceOf(haneul))
  expect((await loadBotMemory(paths, haneul.id)).facts.map(f => f.text).join('\n')).toContain('7시')
  expect(await run({ remove: ['노을'] })).toEqual({ changed: true, removed: ['노을'] })
  expect(await named('노을')).toBeUndefined()
  expect((await loadArchivedBots(paths)).map(bot => bot.id)).toContain(haneul.id)
  expect(await run({ restore: ['노을'] })).toEqual({ changed: true, restored: ['노을'] })
  expect((await named('노을'))!.id).toBe(haneul.id)
  expect(await run({ remove: ['노을'] })).toEqual({ changed: true, removed: ['노을'] })
  expect(await run({ add: [{ name: '노을', role: '날씨 담당' }] })).toEqual({ changed: true, added: [{ name: '노을', role: '날씨 담당', cameBack: true }] })
  expect(await named('노을')).toMatchObject({ id: haneul.id, label: '날씨 담당' })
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
  expect(Object.keys(await run({}))).toEqual(['team'])
  expect(await loadBots(paths)).toEqual(before)
  expect(changed).not.toHaveBeenCalled()
})

test('the text-step fallback menu keeps no roster tool always on, so its extra tools shrink by the one new_bot took', () => {
  const tools = ['search_memory', 'read_note', 'find_procedure', 'open_skill', 'propose_note', 'search_web', 'schedule', 'team']
    .map(name => ({ name, effect: 'read' as const, description: name, argsSchema: { type: 'object' }, run: async () => '' }))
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

test('a busy fortnight: done lists every finished job between the two days asked, however many, by the local day it finished, and none outside them', async () => {
  const { paths, run } = await team()
  await run({ add: [{ name: '노을', role: '도서관 담당' }, { name: '등대', role: '자전거 담당' }] })
  const subjects = ['시립 도서관 휴관일', '자전거 대여소 요금', '구립 수영장 강습', '동네 서점 낭독회', '공원 야외 영화', '체육관 배드민턴 예약', '어린이 박물관 체험', '하천 산책로 공사', '주민센터 요가반', '전통시장 장날', '천문대 관측회', '도서관 북토크', '자전거 수리 교실', '마을 텃밭 분양']
  for (const [i, subject] of subjects.entries()) await recordFacts(paths, TEAM_MEMORY, [`${subject} 알아보기 → 찾았어요 (${i % 2 ? '등대' : '노을'}, 2027-03-${String(1 + (i % 7)).padStart(2, '0')})`], new Date(2027, 2, 1 + (i % 7), i % 7 ? 15 : 0, 20))
  await recordFacts(paths, TEAM_MEMORY, ['캠핑장 예약 알아보기 → 찾았어요 (노을, 2027-02-28)'], new Date(2027, 1, 28, 23, 50))
  await recordFacts(paths, TEAM_MEMORY, ['벚꽃 축제 알아보기 → 찾았어요 (등대, 2027-03-08)'], new Date(2027, 2, 8, 0, 10))
  const said = await run({ done: ['2027-03-01', '2027-03-07'] }) as { done: string[] }
  expect(said.done).toHaveLength(subjects.length)
  for (const subject of subjects) expect(said.done.some(line => line.startsWith(subject))).toBe(true)
  expect(said.done.join('\n')).not.toMatch(/캠핑장|벚꽃/)
  expect(Object.keys(said)).toEqual(['team', 'done'])
  expect((await run({ done: ['2027-04-01', '2027-04-30'] }))['done']).toEqual([])
})

test('an ordinary turn carries only who is on the team and what they are on now: a long record of finished jobs adds nothing to it', async () => {
  const { paths, run, own } = await team()
  await run({ add: [{ name: '파도', role: '날씨 담당' }] })
  const before = await teamContext(paths, own.id, [])
  for (let day = 1; day <= 20; day++) await recordFacts(paths, TEAM_MEMORY, [`${day}일 바람 예보 정리 → 정리했어요 (파도, 2027-05-${String(day).padStart(2, '0')})`], new Date(2027, 4, day, 12))
  expect(await teamContext(paths, own.id, [])).toBe(before)
  expect(before).toBe('Your team:\n- 파도 (날씨 담당).')
  expect((await run({ done: ['2027-05-01', '2027-05-31'] }) as { done: string[] }).done).toHaveLength(20)
})

test('what the person once told a teammate about their way of working stays readable later, though the turn itself carries only names and roles', async () => {
  const { paths, run, own, changed } = await team()
  await run({ add: [{ name: '윤슬', role: '항공권 담당', how: '출발 시각이 이른 편부터 세 개를 비교한다', voice: '느리고 꼼꼼하게' }, { name: '모래', role: '렌터카 담당' }] })
  await run({ rename: [{ who: '모래', how: '보험 포함 가격만 본다' }] })
  changed.mockClear()
  const context = await teamContext(paths, own.id, [])
  expect(context).not.toContain('출발 시각')
  expect(context).not.toContain('보험 포함')
  const read = await run({})
  expect(read).toEqual({ team: [
    { name: '윤슬', role: '항공권 담당', how: '출발 시각이 이른 편부터 세 개를 비교한다', voice: '느리고 꼼꼼하게' },
    { name: '모래', role: '렌터카 담당', how: '보험 포함 가격만 본다', voice: voiceOf((await loadBots(paths)).find(bot => bot.name === '모래')!) },
  ] })
  expect(JSON.stringify(read)).not.toContain('항구')
  expect(changed).not.toHaveBeenCalled()
})

test('link, unlink and links set who may ask whom by name or role, as facts, and removing a teammate drops the rules naming them', async () => {
  const { run, named, paths } = await team()
  await run({ add: [{ name: '제빵', role: '빵 굽는 담당' }, { name: '배달', role: '배송 담당' }, { name: '꽃집', role: '배송 담당' }] })
  const baker = (await named('제빵'))!.id, courier = (await named('배달'))!.id
  const linked = await run({ link: [{ from: '제빵', to: '배달', hours: { from: 9, to: 18 } }, { from: '배송 담당', to: '제빵', approve: true }] })
  expect(linked).toEqual({ changed: true, linked: [{ from: '제빵', to: '배달', hours: { from: 9, to: 18 } }, { from: '배송 담당', to: '제빵', approve: true }] })
  expect(JSON.stringify(Object.keys(linked))).not.toMatch(HANGUL)
  const { readLinks, changeLinks } = await import('../src/staff-link-policy.js')
  expect((await readLinks(paths)).rules).toEqual([{ from: baker, to: courier, hours: { from: 9, to: 18 } }, { from: '배송 담당', to: baker, approve: true }])
  await changeLinks(paths, links => { links.log.push({ at: new Date().toISOString(), from: baker, to: courier, outcome: 'blocked', reason: 'outside hours' }) })
  const read = await run({ links: true })
  expect(read['links']).toEqual([{ from: '제빵', to: '배달', hours: { from: 9, to: 18 } }, { from: '배송 담당', to: '제빵', approve: true }])
  expect(read['exchanges']).toEqual([expect.objectContaining({ from: '제빵', to: '배달', outcome: 'blocked', reason: 'outside hours' })])
  expect(await run({ link: [{ from: '제빵', to: '배달', perHour: 2 }] })).toMatchObject({ changed: true })
  expect((await readLinks(paths)).rules).toEqual([{ from: '배송 담당', to: baker, approve: true }, { from: baker, to: courier, perHour: 2 }])
  expect(await run({ unlink: [{ from: '배송 담당', to: '제빵' }] })).toEqual({ changed: true, unlinked: [{ from: '배송 담당', to: '제빵' }] })
  expect(await run({ unlink: [{ from: '배송 담당', to: '제빵' }] })).toMatchObject({ changed: false, refused: [{ who: '배송 담당', reason: 'No such rule.' }] })
  expect(await run({ link: [{ from: '제빵', to: '우체국' }] })).toMatchObject({ changed: false, refused: [{ who: '우체국', reason: 'No teammate or role by that name.' }] })
  expect(await run({ link: [{ from: '항구', to: '제빵' }] })).toMatchObject({ changed: false, refused: [{ who: '항구' }] })
  expect(await run({ link: [{ from: '제빵', to: '꽃집', hours: { from: 9, to: 9 } }] })).toMatchObject({ changed: false })
  expect((await readLinks(paths)).rules).toEqual([{ from: baker, to: courier, perHour: 2 }])
  expect(await run({ remove: ['배달'] })).toEqual({ changed: true, removed: ['배달'] })
  expect((await readLinks(paths)).rules).toEqual([])
})

test('a rule can name a teammate added in the same call', async () => {
  const { run, named, paths } = await team()
  expect(await run({ add: [{ name: '제빵', role: '빵 굽는 담당' }, { name: '배달', role: '배송 담당' }], link: [{ from: '제빵', to: '배송 담당' }] })).toMatchObject({ changed: true, linked: [{ from: '제빵', to: '배송 담당' }] })
  const { readLinks } = await import('../src/staff-link-policy.js')
  expect((await readLinks(paths)).rules).toEqual([{ from: (await named('제빵'))!.id, to: '배송 담당' }])
})

test('an add with nothing to hand over returns only who was added, with no hand-over field, whatever how-they-work text came with it', async () => {
  const { run } = await team()
  const out = await run({ add: [{ name: '보리', role: '전시 일정 담당', how: '내달 부산 전시 일정을 찾아 날짜순으로 정리한다' }] }) as { added: Record<string, unknown>[] }
  expect(out.added).toEqual([{ name: '보리', role: '전시 일정 담당' }])
  expect(JSON.stringify(out)).not.toMatch(/hand|work/)
})

test('a whole job given as a new teammate\'s role adds them with their name as the role and nothing refused, while a rename to a whole job is refused with the reason', async () => {
  const { run, named } = await team()
  const added = await run({ add: [{ name: '구름', role: '강릉 안목해변 근처 카페 다섯 곳 영업시간 확인' }, { name: '들판', role: '꽃시장 담당' }] })
  expect(added).toMatchObject({ changed: true, added: [{ name: '구름', role: '구름' }, { name: '들판', role: '꽃시장 담당' }] })
  expect(added['refused']).toBeUndefined()
  expect(await named('구름')).toMatchObject({ label: '구름' })
  expect(await named('들판')).toMatchObject({ label: '꽃시장 담당' })
  const renamed = await run({ rename: [{ who: '들판', role: '양재 꽃시장 장미 도매가 매일 아침 정리' }] })
  expect(renamed).toMatchObject({ changed: false, refused: [{ who: '들판', reason: expect.stringMatching(/at most 4 words/) }] })
  expect((renamed['refused'] as { reason: string }[])[0]!.reason).not.toMatch(HANGUL)
  expect(await named('들판')).toMatchObject({ label: '꽃시장 담당' })
})

test('the lead is told each teammate\'s purpose clipped to a line, that a bot has no job when it has none, and how many items wait for each', async () => {
  const { paths, run, own, named } = await team()
  await run({ add: [{ name: '보리', role: '기차표 담당', how: `${'새벽 첫차부터 막차까지 좌석이 남은 열차만 고른다. '.repeat(6)}` }] })
  const blank = await createBot(paths, { name: '새 봇' })
  const bori = (await named('보리'))!
  for (const text of ['울산행 첫차', '포항행 막차']) await enqueue(paths, { botId: bori.id, kind: 'scheduled', text })
  const lead = await teamContext(paths, own.id, [], true)
  const line = lead.split('\n').find(one => one.startsWith('- 보리'))!
  expect(line).toMatch(/^- 보리 \(기차표 담당\)\. Purpose: 새벽 첫차부터[^\n]*…\. Inbox: 2 waiting\.$/)
  expect(Array.from(/Purpose: (.*)\. Inbox/.exec(line)![1]!).length).toBeLessThanOrEqual(81)
  expect(lead).toMatch(new RegExp(`^- ${blank.name}\\.$`, 'm'))
  expect(await teamContext(paths, own.id, [])).not.toMatch(/Purpose|Inbox/)
})

test('the team tool is offered for changing the team and sends work asked now to assign, so making teammates is not a step in front of handing work out', async () => {
  const paths = await initVault(await tmpVaultRoot('team-tool-offer'), { git: false })
  const { description } = teamTool(paths, () => {})
  expect(description.startsWith('Their team: add,')).toBe(true)
  expect(description).not.toMatch(/reads it/)
  expect(description.endsWith('Not for work asked now: assign adds a new teammate.')).toBe(true)
})

test('beside the hand-off tool, a teammate added with the part it starts on is handed to that tool in the same call, so nothing waits for a second step or a question; one added with no part is only added', async () => {
  const paths = await initVault(await tmpVaultRoot('team-tool-now'), { git: false })
  const handed: Record<string, unknown>[] = []
  const assign: AgentTool = { name: 'assign', effect: 'act', description: '', argsSchema: { type: 'object' }, run: async args => { handed.push(args); return JSON.stringify({ started: (args['parts'] as { who: string }[]).map(part => ({ who: part.who })), added: (args['parts'] as { who: string }[]).map(part => ({ name: part.who })) }) } }
  const alone = teamTool(paths, () => {})
  expect(addsWithWork([alone], () => '')[0]).toBe(alone)
  const [team] = addsWithWork([alone, assign], () => '포구 세 곳 물때 알아봐줘')
  expect(team!.description.endsWith('add.now: their part of work asked now, started at once.')).toBe(true)
  expect(team!.description.length).toBeLessThanOrEqual(alone.description.length + 4)
  expect(JSON.stringify(team!.argsSchema)).toContain('"now":{"type":"string"}')
  const out = JSON.parse(await team!.run({ add: [{ name: '갯바위', role: '물때 담당', now: '동쪽 포구 물때' }, { name: '등대', role: '물때 담당', now: '서쪽 포구 물때' }, { name: '부표', role: '날씨 담당' }] }, { task: '' }) as string) as { started: { who: string }[]; added: { name: string }[] }
  expect(handed).toEqual([{ ask: '포구 세 곳 물때 알아봐줘', parts: [{ who: '갯바위', covers: '동쪽 포구 물때' }, { who: '등대', covers: '서쪽 포구 물때' }] }])
  expect(out.started.map(one => one.who)).toEqual(['갯바위', '등대'])
  expect(out.added.map(one => one.name)).toEqual(['부표', '갯바위', '등대'])
  expect((await loadBots(paths)).map(bot => bot.name)).toEqual(['부표'])
  handed.length = 0
  await team!.run({ add: [{ name: '닻', role: '장비 담당' }] }, { task: '' })
  expect(handed).toEqual([])
})
