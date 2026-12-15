import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as core from 'core'
import { AUTO_REVIEW, continuationPrompt, createBot, createTask, listTasks, memberPersona, partOutcome, teammateOf, settleMember, TAKEN_OFF, updateTask, type DelegatedTask, type TeamMember, type VaultPaths } from 'core'
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { teamRunner, type TurnKit } from '../src/main/team-runner.js'
import { assigned } from './assigned.js'
import { SPEAK_RULE } from '../../../packages/core/src/prompt.js'
import { judged, JUDGED, sessionRules } from '../../../packages/core/test/rules.js'
import { readCard } from '../../../packages/core/test/result-card.js'
import { retryTransient } from '../../../packages/core/src/rename-with-retry.js'
import { fakeClockEach } from './helpers/fake-clock.js'
fakeClockEach()

type Run = NonNullable<Parameters<typeof teamRunner>[0]['run']>
const jobOf = (members: readonly TeamMember[]): DelegatedTask => ({ id: 't', botId: 'b1', goal: '맡긴 일', createdAt: '', team: { members: members.map(m => ({ ...m, background: true })), hires: members.length, maxHires: 8, maxDepth: 2, big: false } }) as unknown as DelegatedTask
const card = (task: DelegatedTask) => readCard(continuationPrompt(task, 'report'))
const temporary = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const vault = async (tag: string): Promise<VaultPaths> => { await mkdir(temporary, { recursive: true }); return { cache: join(await mkdtemp(join(temporary, `engram-c16a-${tag}-`)), '.engram') } as unknown as VaultPaths }
const PAGE: Record<string, string> = { 교토: 'https://fx.example.jp/kyoto', 고베: 'https://fx.example.jp/kobe', 나라: 'https://fx.example.jp/nara', 센다이: 'https://fx.example.jp/sendai' }
const SAID = (city: string): string => `${city}은 엔화 약세로 원화 환산 경비가 작년보다 10% 줄었어요. [${city} 환율 소식](${PAGE[city]})`
const three = () => ['교토', '고베', '나라'].map(city => ({ who: city, brief: `${city} 환율 영향` }))
afterEach(() => { vi.useRealTimers() })

async function lane(tag: string, ask: string, opts: { hold?: boolean; hang?: boolean } = {}) {
  const paths = await vault(tag)
  const created = await createTask(paths, ask, 'b1')
  await updateTask(paths, created.id, t => { t.state = 'running'; t.turns = 1 })
  const models: string[] = [], quick: string[] = [], prompts: string[] = [], signals = new Map<string, AbortSignal>()
  let release = (): void => undefined
  const held = opts.hold ? new Promise<void>(resolve => { release = resolve }) : undefined
  const run: Run = async (deps, prompt, options = {}) => {
    options.onStart?.(); models.push(prompt.slice(0, 20)); prompts.push(`${options.persona ? `${options.persona.who}\n${options.persona.rule}` : ''}\n${prompt}`)
    const part = prompt.split('Your part:\n')[1]?.split('\n')[0] ?? '', city = Object.keys(PAGE).find(name => part.includes(name)) ?? '교토'
    if (options.signal) signals.set(city, options.signal)
    if (opts.hang) await new Promise((_, reject) => options.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
    await held
    await deps.tools.find(t => t.name === 'hand_back')?.run({ items: [{ text: SAID(city), sources: [PAGE[city]!] }], status: 'done' }, { task: '' })
    return { answer: '', steps: [], fellBack: false }
  }
  const engine = { id: 'claude', quick: async (prompt: string) => { quick.push(prompt); return '' } } as unknown as TurnKit['engine']
  const team = teamRunner({ paths, askFor: () => undefined, waitingForPerson: () => false, closeSession: () => undefined, endLane: () => undefined, step: () => undefined, changed: () => undefined, run })
  const kit: TurnKit = { engine, workdir: {} as TurnKit['workdir'], guided: false, said: () => ask, toolsFor: async one => team.tools(one, kit, () => undefined) }
  const tools = team.tools('bot-b1', kit, () => undefined)
  const job = (parts: Record<string, unknown>[], card = ask) => assigned(paths, team, kit, created.id, parts, card)
  const steer = async (args: Record<string, unknown>) => JSON.parse(await tools.find(t => t.name === 'steer')!.run(args, { task: '' })) as { started: unknown[]; takenOff?: string[] }
  const members = async () => (await listTasks(paths))[0]!.team!.members
  const working = () => vi.waitFor(async () => expect((await members()).every(m => m.state === 'working')).toBe(true))
  return { paths, job, steer, members, working, release, team, assign: tools.find(t => t.name === 'assign')!, models, quick, prompts, signals }
}

describe('c16a: one writer for the helpers\' answer (cause M)', () => {
  it('an unnamed three-way split comes back as three hand-backs, each helper\'s sentence and link as written; assign does not close the turn', async () => {
    const { job, assign, models, quick } = await lane('split', '교토 고베 나라 환율 영향 하나씩 살펴서 묶어줘')
    const members = await job(['교토', '고베', '나라'].map(city => ({ brief: `${city} 여행 경비에 엔화 환율이 주는 영향` })))
    expect(members.map(m => [m.role, m.state, m.review, m.result])).toEqual(['교토', '고베', '나라'].map(city => ['helper', 'done', { ok: true, note: AUTO_REVIEW }, SAID(city)]))
    expect(card(jobOf(members)).parts.map(p => [p.state, p.result])).toEqual(['교토', '고베', '나라'].map(city => ['done', SAID(city)]))
    expect(assign.closes).toBeUndefined()
    expect(models).toHaveLength(3)
    expect(quick).toHaveLength(0)
  })

  it('the table shape is a rule in the hand-back note, never a table the host builds: what is stored is each helper\'s own words', async () => {
    const { job, quick } = await lane('prose', '세 도시 엔화 흐름을 하나씩 살펴서 묶어줘')
    const stored = await job(three())
    const text = continuationPrompt(jobOf(stored), 'report')
    expect(quick).toHaveLength(0)
    expect(text.split('\n').filter(line => /^\s*\|.*\|\s*$/.test(line))).toHaveLength(0)
    expect(readCard(text).parts.map(p => p.result)).toEqual(['교토', '고베', '나라'].map(SAID))
    expect(stored.map(m => m.result)).toEqual(['교토', '고베', '나라'].map(SAID))
    for (const m of stored) expect(m.data).toBeUndefined()
  })

  it('a part added mid-work ("센다이도 넣어") comes back with the first three in the one hand-back', async () => {
    const { job, steer, members, working, release } = await lane('steer', '교토 고베 나라 환율 영향 하나씩 살펴서 묶어줘', { hold: true })
    const done = job(three())
    await working()
    expect((await steer({ ask: '교토 고베 나라 센다이 환율 영향', add: [{ who: '센다이', brief: '센다이 환율 영향' }] })).started).toHaveLength(1)
    release()
    await done
    await vi.waitFor(async () => expect((await members()).map(m => [m.role, m.state, m.result])).toEqual(['교토', '고베', '나라', '센다이'].map(city => [city, 'done', SAID(city)])))
  })

  it('a split comparison carries one measure to every part through the lead\'s brief and the ask card, byte for byte', async () => {
    const { job, paths, prompts, quick } = await lane('measure', '태블릿 세 종 값을 하나씩 견줘줘')
    const measure = '가격: 와이파이 기본 모델 최저 용량의 국내 출시가, 원 단위'
    await job(['갤럭시 탭', '아이패드', '서피스'].map(name => ({ who: name.replace(/\s/g, ''), brief: `${name} 가격\n${measure}` })), `태블릿 세 종 가격 비교. ${measure}`)
    expect(prompts).toHaveLength(3)
    for (const prompt of prompts) expect(prompt).toContain(measure)
    const task = (await listTasks(paths))[0]!
    expect(task.team!.ask).toContain(measure)
    expect(task.team!.members.map(m => m.brief.endsWith(measure))).toEqual([true, true, true])
    expect(quick).toHaveLength(0)
  })

  it('"멈춰" while the helpers work: every part ends at once, no helper\'s words are made up and nothing is written after', async () => {
    const { job, team, members, quick, signals, assign } = await lane('stop', '교토 고베 환율 영향 알아봐줘', { hang: true })
    let reported = false
    void job(three().slice(0, 2)).then(() => { reported = true })
    await vi.waitFor(() => expect(signals.size).toBe(2))
    const at = Date.now()
    await team.stop('bot-b1')
    expect(Date.now() - at).toBeLessThan(1000)
    expect((await members()).map(m => [m.state, m.result])).toEqual([['released', undefined], ['released', undefined]])
    for (const city of ['교토', '고베']) expect(signals.get(city)!.aborted).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(reported).toBe(false)
    expect(quick).toHaveLength(0)
    expect(assign.closes).toBeUndefined()
  })

  it('a helper that asks the person or made a file leaves the answer to the lead (no hand-back turn)', () => {
    const at = Date.now(), base = { parentId: null, depth: 1, background: true as const, sessionKey: 's', hiredAt: new Date(at).toISOString() }
    const looked: TeamMember = { ...base, id: 'm1', role: '보람', botId: 'b-1', brief: '교토 환율', lookup: true, state: 'done', result: '교토는 조금 내렸어요. [환율 소식](https://fx.example.jp/kyoto)' }
    const task = (members: TeamMember[]) => ({ id: 't', botId: 'b1', goal: '교토 엔화 시세를 살펴서 칸으로 나눠줘', createdAt: new Date(at).toISOString(), team: { members, hires: members.length, maxHires: 8, maxDepth: 2, big: false } }) as unknown as DelegatedTask
    const made = continuationPrompt(task([looked, { ...base, id: 'm2', role: '누리', botId: 'b-2', brief: '표 만들기', state: 'done', result: '만들었어요', files: ['환율표.xlsx'], handBack: { items: [{ text: '만들었어요', sources: ['환율표.xlsx'] }], status: 'done' } }]), 'report')
    expect(made).toContain('Files made: 환율표.xlsx')
    expect(readCard(made).parts.map(one => [one.who, one.state])).toEqual([['보람', 'done'], ['누리', 'done']])
    const asking = card(task([looked, { ...base, id: 'm2', role: '누리', botId: 'b-2', brief: '표 만들기', state: 'waiting', result: '어느 달 기준으로 할까요?' }]))
    expect(asking.parts.map(one => [one.who, one.state, one.result])).toEqual([['보람', 'done', looked.result], ['누리', 'asking', '어느 달 기준으로 할까요?']])
    expect(asking.fact).toContain('waiting on the person\'s answer: 누리')
    expect(card(task([looked])).parts.map(one => one.result)).toEqual([looked.result])
  })
})

describe('c16a: the writer works to the answer\'s due (cause F2)', () => {
  const T0 = Date.parse('2026-11-19T01:00:00Z')
  const WORDS = '토요일 강릉은 맑고 낮 12도예요. [기상 예보](https://weather.example.kr/gangneung)'
  const handed = (outcome: Partial<Parameters<typeof settleMember>[1]> = {}): TeamMember => {
    const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '하람', brief: '강릉 토요일 일요일 하늘 살피기', topic: '강릉 날씨', botId: 'bot-m1', lookup: true, background: true, state: 'working', sessionKey: 's1', hiredAt: new Date(T0 - 20_000).toISOString() }
    settleMember(m, { answer: '', handBack: { items: [{ text: WORDS, sources: ['https://weather.example.kr/gangneung'] }], status: 'done' }, ...outcome }, new Date(T0 - 1000).toISOString())
    return m
  }
  const task = (m: TeamMember) => ({ id: 't', botId: 'b1', goal: '하람이는 강릉 토요일 일요일 하늘 살펴봐', createdAt: new Date(T0 - 20_000).toISOString(), team: { members: [m], hires: 1, maxHires: 8, maxDepth: 2, big: false } }) as unknown as DelegatedTask

  it('a hand-off that came back: the lead step gets the teammate\'s words and page exactly, with no repair in between', () => {
    const m = handed()
    expect(card(task(m)).parts).toEqual([{ who: '하람', state: 'done', result: WORDS, sources: ['https://weather.example.kr/gangneung'] }])
    expect(m.result).toBe(WORDS)
    expect(m.data).toBeUndefined()
    expect(partOutcome(m)).toBe('found')
  })

  it('the hand-back is ready the moment it is asked for: no writer argument, no timer, and the note leaves the writing to the lead', () => {
    vi.useFakeTimers({ now: T0 })
    const out = continuationPrompt(task(handed()), 'report')
    expect(Date.now()).toBe(T0)
    expect(vi.getTimerCount()).toBe(0)
    expect(readCard(out).parts.map(one => one.result)).toEqual([WORDS])
  })

  it('c16a r2: a teammate cut at its time limit with no hand-back reaches the lead as unfinished, with none of its words and no host line', () => {
    const m = handed({ handBack: undefined })
    expect(m).toMatchObject({ state: 'done', unfinished: true })
    expect(m.result).toBeUndefined()
    expect(card(task(m)).parts).toEqual([{ who: '하람', part: '강릉 날씨', state: 'ended:no-result' }])
  })
})

describe('c16a: the fallback reads like one person (cause F2, c15b r3 #1)', () => {
  const GU = 'https://www.suyeong.go.kr/fireworks', BLOG = 'https://blog.naver.com/someone/123', TICKET = 'https://www.suyeong.go.kr/seats'
  it('one part, an event told twice in other words: the teammate\'s three lines reach the lead in its own order with each line\'s own page', () => {
    const lines = [`부산 불꽃축제는 11월 15일 밤 광안리 바닷가에서 시작해요. [수영구청](${GU})`, `블로그에도 11월 15일 광안리라고 나와요. [네이버 블로그](${BLOG})`, `유료 관람석 예매는 11월 3일부터 받아요. [수영구청](${TICKET})`]
    const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '이든', brief: '부산 불꽃축제 날짜 찾기', topic: '부산 불꽃축제', botId: 'bot-m1', lookup: true, state: 'working', sessionKey: 's1', hiredAt: new Date().toISOString() }
    settleMember(m, { answer: '', handBack: { items: lines.map((text, i) => ({ text, sources: [[GU, BLOG, TICKET][i]!] })), status: 'done' } }, new Date().toISOString())
    const back = card(jobOf([m]))
    expect(back.parts[0]!.result!.split('\n')).toEqual(lines)
    expect(back.parts[0]!.sources).toEqual([GU, BLOG, TICKET])
    expect(JSON.stringify(back.parts)).not.toMatch(/이든이 찾아보니|\(이든\)/)
  })

  it('how a day is said is the model\'s rule; a teammate\'s dated sentence is handed back untouched', () => {
    const said = '판교 리액트 밋업이 12월 9일에 열려요. [밋업](https://meetup.example.kr/react)\n판교 개발자 모임은 12월 16일 저녁이에요. [밋업](https://meetup.example.kr/notice)'
    const m: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '이든', brief: '판교 코딩 모임 알아보기', botId: 'bot-m1', lookup: true, state: 'done', sessionKey: 's1', hiredAt: new Date().toISOString(), result: said }
    expect(card(jobOf([m])).parts[0]!.result).toBe(said)
    expect(sessionRules({ engineId: 'claude', desktop: false, tools: ['assign', 'steer', 'stop'] })).toContain(SPEAK_RULE)
  })

  it('c15b r3 #1: three parts with nothing new each hand back their own sentence; saying it plainly once is the lead\'s rule', () => {
    const quiet = ['피그마', '미로', '캔바'].map((topic, i) => {
      const m: TeamMember = { id: String(i), parentId: null, depth: 1, role: ['하은', '준', '소윤'][i]!, brief: `${topic} 새 기능`, topic, botId: `b${i}`, lookup: true, state: 'working', sessionKey: `s${i}`, hiredAt: new Date().toISOString() }
      settleMember(m, { answer: '', handBack: { items: [{ text: `${topic}는 이번 주에 새로 나온 기능을 찾지 못했어요.`, sources: [`https://example.com/${i}`] }], status: 'nothing' } }, new Date().toISOString())
      return m
    })
    expect(quiet.map(m => m.handBack?.status)).toEqual(['nothing', 'nothing', 'nothing'])
    const back = card(jobOf(quiet))
    expect(back.parts.map(one => [one.who, one.state, one.sources])).toEqual([['하은', 'nothing', ['https://example.com/0']], ['준', 'nothing', ['https://example.com/1']], ['소윤', 'nothing', ['https://example.com/2']]])
    for (const [i, topic] of ['피그마', '미로', '캔바'].entries()) expect(back.parts[i]!.result).toContain(`${topic}는 이번 주에 새로 나온 기능을 찾지 못했어요.`)
    expect(sessionRules({ engineId: 'claude', desktop: false, tools: ['assign', 'steer', 'stop'] })).toContain(SPEAK_RULE)
  })
})

describe('c16a r2: review findings', () => {
  it('#3: a part the person replaces mid-work ("나라 말고 센다이로") is no part of the hand-back; the new part is', async () => {
    const { job, steer, members, working, release } = await lane('swap', '교토 고베 나라 환율 영향 하나씩 살펴서 묶어줘', { hold: true })
    const done = job(three())
    await working()
    expect((await steer({ ask: '교토 고베 센다이 환율 영향', job: '나라', replace: [{ who: '센다이', brief: '센다이 환율 영향' }] })).takenOff).toHaveLength(1)
    release()
    await done
    await vi.waitFor(async () => expect((await members()).filter(m => m.state === 'done').map(m => [m.role, m.result])).toEqual(['교토', '고베', '센다이'].map(city => [city, SAID(city)])))
    const member = (await members()).find(m => m.role === '나라')!
    expect(member).toMatchObject({ state: 'released', review: { ok: false, note: TAKEN_OFF } })
    expect(member.result).toBeUndefined()
    expect(continuationPrompt(jobOf(await members()), 'report')).not.toContain('나라')
  })

  it('a file write that waits out a real retry mid-work does not run the job clock out: every held part still hands back its own words', async () => {
    const { job, working, release } = await lane('retry', '교토 고베 나라 환율 영향 하나씩 살펴서 묶어줘', { hold: true })
    const done = job(three())
    await working()
    let tries = 0
    await retryTransient(async () => { if (!tries++) throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }, 'win32')
    release()
    expect((await done).map(m => [m.role, m.state, m.result])).toEqual(['교토', '고베', '나라'].map(city => [city, 'done', SAID(city)]))
  })

  it('c16a r3 (Codex r2 #2): a part the person replaces mid-work stops working at once, not only leaves the answer', async () => {
    const { job, steer, signals, working, release } = await lane('halt', '삿포로 나고야 나라 환율 영향 하나씩 살펴봐줘', { hold: true })
    const done = job(three())
    await working()
    await vi.waitFor(() => expect(signals.size).toBe(3))
    expect(signals.get('나라')?.aborted).toBe(false)
    await steer({ ask: '교토 고베 환율 영향', job: '나라', replace: [] })
    expect(signals.get('나라')!.aborted).toBe(true)
    expect(signals.get('교토')!.aborted).toBe(false)
    release()
    expect((await done).filter(m => m.state === 'done').map(m => m.role)).toEqual(['교토', '고베'])
  })

  it('#3: taking one part off with nothing new lets the rest finish and hands back those alone', async () => {
    const { job, steer, working, release } = await lane('drop', '교토 고베 나라 환율 영향 하나씩 살펴서 묶어줘', { hold: true })
    const done = job(three())
    await working()
    await steer({ ask: '교토 나라 환율 영향', job: '고베', replace: [] })
    release()
    expect((await done).filter(m => m.state === 'done').map(m => [m.role, m.result])).toEqual(['교토', '나라'].map(city => [city, SAID(city)]))
  })

  it('#1: a helper\'s facts from two pages each keep their own page in what the lead is handed', () => {
    const at = Date.now(), SAM = 'https://www.samsung.com/sec/tablets/galaxy-tab-s11/', YNA = 'https://www.yna.co.kr/view/AKR2026090500001'
    const helper: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '탭 조사', topic: '갤럭시 탭 S11', brief: '갤럭시 탭 S11 가격과 출시일', lookup: true, state: 'released', review: { ok: true, note: 'auto: sourced lookup' }, sessionKey: 's1', hiredAt: new Date(at).toISOString(),
      result: `가격: 기본 모델 국내 출고가 119만 9천 원이에요. [삼성닷컴](${SAM})\n출시일: 2026년 9월 5일에 국내 출시됐어요 ([연합뉴스](${YNA})).`, sources: [SAM, YNA] }
    const other: TeamMember = { ...helper, id: 'm2', topic: '아이패드', brief: '아이패드 가격', result: '아이패드 기본 모델은 59만 9천 원이에요. [애플](https://www.apple.com/kr/ipad/)', sources: ['https://www.apple.com/kr/ipad/'] }
    const back = card(jobOf([helper, other]))
    const tab = back.parts.find(one => one.part === '갤럭시 탭 S11')!
    expect(tab.result).toBe(helper.result)
    expect(tab.sources).toEqual([SAM, YNA])
    const lines = tab.result!.split('\n')
    expect(lines.find(line => line.includes('119만 9천 원'))).toContain(`](${SAM})`)
    expect(lines.find(line => line.includes('9월 5일'))).toContain(`](${YNA})`)
    expect(JSON.stringify(back.parts).match(/apple\.com/g)).toHaveLength(2)
  })

  it('#2: no host writer is left to give a due to: the written-report layer is gone from core and from the runner', () => {
    expect(Object.keys(core).filter(key => /report|merg|helper|written/i.test(key)).sort()).toEqual(['HELPER_PERSONA', 'hybridMerge', 'mergeBySubject', 'mergeInto', 'mergeMemory', 'mergeWorkspace', 'pageReport'])
    expect(core.TEAM_ANSWER_MS).toBe(28_000)
    expect(Object.keys(core)).toContain('continuationPrompt')
    expect(Object.keys(core)).not.toContain('handBacks')
  })

  it('#2: a part marked late that has handed back is given to the result step with its own words at once, never as still working; one still out past the due is still working with no words', () => {
    const m = (landed: boolean): TeamMember => {
      const one: TeamMember = { id: 'm1', parentId: null, depth: 1, role: '하람', brief: '강릉 날씨', topic: '강릉', botId: 'bot-1', lookup: true, background: true, late: true, state: 'working', sessionKey: 's', hiredAt: '2026-01-05T01:00:00.000Z', sources: ['https://weather.example.kr/g'] }
      if (landed) settleMember(one, { answer: '', handBack: { items: [{ text: '강릉은 맑아요. [예보](https://weather.example.kr/g)', sources: ['https://weather.example.kr/g'] }], status: 'done' } }, '2026-01-05T01:00:30.000Z')
      return one
    }
    const task = (landed: boolean, lateTold: boolean) => ({ id: 't', botId: 'b1', goal: '하람이는 강릉 날씨 찾아봐', createdAt: '2026-01-05T01:00:00.000Z', team: { members: [m(landed)], hires: 1, maxHires: 8, maxDepth: 2, big: false, ...(lateTold ? { lateTold: true as const } : {}) } }) as unknown as DelegatedTask
    expect(card(task(false, false)).parts).toEqual([{ who: '하람', part: '강릉', state: 'working' }])
    for (const lateTold of [false, true]) expect(card(task(true, lateTold)).parts[0]).toMatchObject({ who: '하람', state: 'done', result: '강릉은 맑아요. [예보](https://weather.example.kr/g)' })
  })

  it('#4: a teammate writes a date as its results give it; its own note asks for no report block and the host shows no day of its own', async () => {
    const paths = await vault('rule')
    const bot = await createBot(paths, { name: '하람' })
    const persona = memberPersona({ id: 'm1', parentId: null, depth: 1, role: '하람', brief: '강릉 장날 찾기', lookup: true, state: 'hired', sessionKey: 's', hiredAt: new Date().toISOString() }, await teammateOf(paths, bot.id, ''))
    expect(persona.who).toContain('You are 하람, on this person\'s team.')
    expect(`${persona.who}${persona.rule}`).not.toMatch(/report block|"facts"/)
    expect(judged(core.MEMBER_RULE, persona)).toEqual(JUDGED)
  })
})
