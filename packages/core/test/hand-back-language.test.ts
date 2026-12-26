import { expect, it } from 'vitest'
import { appTurn, continuationPrompt, type DelegatedTask } from '../src/delegated-tasks.js'
import { handBackTool, memberLifecycle } from '../src/team-hire-tools.js'

const job = (goal: string): DelegatedTask => ({ id: 't1', goal, botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [], team: { members: [], hires: 0, maxHires: 8, maxDepth: 3, big: false } }) as DelegatedTask
const handIn = async (brief: string, text: string) => {
  const task = job(brief)
  const part = memberLifecycle.create(task, null, { role: '로스터리', brief }, '2026-12-01T00:00:00.000Z')
  const kept: string[] = []
  const out = JSON.parse(await handBackTool(part, () => 1000, back => kept.push(...back!.items.map(item => item.text))).run({ items: [{ text, sources: ['https://roastery.example/menu'] }], status: 'done' }, { task: '' }))
  return { out, kept }
}

it.each([
  ['강릉 안목해변 근처 원두 로스터리 한 곳 찾아 주세요', 'Bean Brothers: open 9 to 6, hand-drip from 5,000 won', 'Korean'],
  ['강릉 안목해변 근처 원두 로스터리 한 곳 찾아 주세요', 'ビーンブラザーズ: 9時から18時まで営業', 'Korean'],
  ['Find one bean roaster near Anmok beach', '빈브라더스: 오전 9시부터 오후 6시까지 영업', 'English'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', 'Quiet rooms with a sea view and breakfast', 'Korean'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', 'Sea view, breakfast', 'Korean'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', 'We booked two rooms', 'Korean'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', 'Haus Edelweiss Pension', 'Korean'],
  ['Find one guesthouse near the German village in Namhae', '남해 독일마을 펜션', 'English'],
])('a hand-back written in another language than its brief is refused with the language to use and where a name goes, whatever its length, and nothing is kept (%s)', async (brief, text, language) => {
  const { out, kept } = await handIn(brief, text)
  expect(out.accepted).toBe(false)
  expect(out.reason).toContain(language)
  expect(out.reason).toContain('A name in another language stays as written inside that text.')
  expect(out.reason).not.toMatch(/[가-힣]/)
  expect(kept).toEqual([])
})

it.each([
  ['강릉 안목해변 근처 원두 로스터리 한 곳 찾아 주세요', 'ビーンブラザーズ 江陵店: 오전 9시부터 오후 6시까지, 핸드드립 5,000원'],
  ['Find one bean roaster near Anmok beach', '빈브라더스 (Bean Brothers): open 9 to 6'],
  ['1, 2', '3'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', 'Haus Edelweiss Pension, 독일마을 광장 옆 펜션'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', '89,000'],
  ['Find one guesthouse near the German village in Namhae', '남해 독일마을 펜션, by the square'],
  ['남해 독일마을 근처 숙소 한 곳 찾아 주세요', '2026-12-24 → 12-26'],
])('a hand-back in its brief\'s language goes through, with names kept as written', async (brief, text) => {
  const { out, kept } = await handIn(brief, text)
  expect(out.accepted).toBe(true)
  expect(kept).toEqual([text])
})

it('the turn that writes the result names the person\'s language from what they asked, whatever the results are written in', () => {
  const card = continuationPrompt(job('강릉 원두 로스터리 두 곳 비교해 줘'), 'report')
  expect(card.split('\n')[1]).toBe(appTurn('강릉 원두 로스터리 두 곳 비교해 줘'))
  expect(appTurn('강릉 원두 로스터리 두 곳 비교해 줘')).toContain(' in Korean, ')
  expect(appTurn('Compare two roasters in Gangneung')).toContain(' in English, ')
  expect(appTurn('江陵のロースターを二つ比べて')).toContain(' in Japanese, ')
})
