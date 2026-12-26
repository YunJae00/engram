import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { createBotThreads } = await import('../src/renderer/src/lib/botThreads.js')
const { ActivityLine } = await import('../src/renderer/src/components/ActivityLine.js')
const { roomActivity } = await import('../src/renderer/src/lib/sentTurn.js')
const { threadT } = await import('../src/renderer/src/lib/threadLang.js')

const id = 'bot-desk', channel = `bot-${id}`
type Store = ReturnType<typeof createBotThreads>
const self = { id, name: '하늘' }
const draw = (store: Store) => {
  const thread = store.thread(id), chat = renderToStaticMarkup(createElement(BotMessages, { messages: thread.messages, self, busy: thread.busy }))
  expect(chat).not.toMatch(/bots-typing|activity-/)
  return chat + renderToStaticMarkup(createElement(ActivityLine, { now: roomActivity(threadT('ko'), thread.messages, { busy: thread.busy, workLines: thread.workLines, awaitingModel: !!thread.awaitingModel, speakers: thread.speakers ?? {}, makers: [], jobs: { jobs: [] } }, self, new Map()) }))
}
const names = (html: string) => [...html.matchAll(/data-testid="activity-names">([^<]*)</g)].map(match => match[1])
const lines = (html: string) => [...html.matchAll(/data-testid="activity-label">([^<]*)</g)].map(match => match[1])
const text = (html: string) => html.replace(/<[^>]+>/g, ' ')

const ack = '영수증 폴더부터 열어 볼게요.'
const narration = ['폴더가 비어 있어서 다운로드 폴더도 볼게요.', '세 장 찾았고 금액을 더하는 중이에요.']
function working(): Store {
  const store = createBotThreads()
  store.begin(id, '지난달 택시 영수증 합계 내줘')
  store.handleEvent({ type: 'bot:step', channel, line: 'list_files: 영수증' })
  for (let step = 0; step < narration.length; step++) store.handleEvent({ type: 'bot:step', channel, line: 'read_file: 다운로드/택시.pdf' })
  return store
}

describe('the live activity line', () => {
  it('is the only working indicator, follows the newest step in Korean, and never draws the bot\'s in-between sentences', async () => {
    const store = working()
    expect(store.thread(id).workLines.at(-1)).toBe('read_file: 다운로드/택시.pdf')
    const html = draw(store)
    expect(lines(html)).toHaveLength(1)
    expect(lines(html)[0]).toMatch(/[가-힣]/)
    expect(text(html)).not.toMatch(/read_file|list_files|\.pdf/)
    for (const said of [ack, ...narration]) expect(html).not.toContain(said)
    store.handleEvent({ type: 'bot:step', channel, line: 'search_web: 택시 요금 영수증 양식' })
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['“택시 요금 영수증 양식” 검색하는 중']))
    expect(draw(store)).not.toContain('bubble-msg assistant pending')
  })

  const endings: Record<string, (store: Store) => void> = {
    answered: store => store.handleEvent({ type: 'chat:done', channel, text: '합계는 42,300원이에요.' }),
    failed: store => store.handleEvent({ type: 'chat:error', channel, message: 'boom' }),
    stopped: store => { store.stop(id, '멈췄어요.') },
    'stopped with a marker': store => { store.stop(id, '멈췄어요.', '멈췄어요.') },
  }
  it.each(Object.keys(endings))('is gone once the turn has %s, and leaves no step or in-between sentence behind', async name => {
    const store = working()
    endings[name]!(store)
    await vi.waitFor(() => expect(store.thread(id).busy).toBe(false))
    const html = draw(store)
    expect(lines(html)).toEqual([])
    expect(html).not.toContain('data-testid="bots-typing"')
    for (const said of narration) expect(html).not.toContain(said)
    expect(text(html)).not.toMatch(/일하는 중|검색하는 중|읽는 중/)
    store.begin(id, '다시 해줘')
    expect(lines(draw(store))).toHaveLength(1)
  })

  it('keeps the last real step through a sentence the bot writes, a reply to a mid-work message included, and never shows that sentence', async () => {
    const store = working()
    const step = lines(draw(store))[0]
    store.noteUser(id, '카드 영수증도 같이 봐줘', [], true)
    await vi.waitFor(() => expect(lines(draw(store))).toEqual([step]))
    expect(store.thread(id).workLines.at(-1)).toBe('read_file: 다운로드/택시.pdf')
    expect(draw(store)).not.toContain('카드 영수증도 넣을게요.')
    store.handleEvent({ type: 'bot:step', channel, line: 'read_file: 카드내역.pdf' })
    await vi.waitFor(() => expect(lines(draw(store))).toHaveLength(1))
    store.handleEvent({ type: 'chat:done', channel, text: '합계는 51,900원이에요.' })
    await vi.waitFor(() => expect(store.thread(id).busy).toBe(false))
    expect(text(draw(store))).not.toMatch(/카드 영수증도 넣을게요|영수증 폴더부터/)
  })

  it('says who is typing before the first step, never the bot\'s own sentence', async () => {
    const store = createBotThreads()
    store.begin(id, '거실 전등 교체 업체 알아봐 줘')
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['입력 중']))
    expect(names(draw(store))).toEqual(['하늘'])
  })

  it('shows the whole saved answer when a message came between its opening words and the rest', () => {
    const store = createBotThreads()
    store.load(id, [
      { role: 'user', text: '이번 주 택배 두 개 언제 와?' },
      { role: 'assistant', text: '두 개 다 확인했어요. ', progress: true },
      { role: 'user', text: '도착 날짜도 같이 알려줘' },
      { role: 'assistant', text: '두 개 다 확인했어요. 목요일과 금요일에 와요.' },
    ])
    expect(text(draw(store))).toContain('두 개 다 확인했어요. 목요일과 금요일에 와요.')
  })

  it('draws words as they stream with the one line under them, keeps them as a row once a step follows, and the answer lands whole after a message sent mid-work', async () => {
    const store = createBotThreads()
    store.begin(id, '어제 동아리 모임 내용 간추려 줘')
    store.handleEvent({ type: 'chat:token', channel, text: '회의록부터 펼쳐 볼게요.' })
    const streaming = text(draw(store))
    expect(lines(draw(store))).toEqual(['입력 중'])
    expect(streaming.indexOf('회의록부터')).toBeGreaterThan(-1)
    expect(streaming.indexOf('회의록부터')).toBeLessThan(streaming.indexOf('입력 중'))
    store.noteUser(id, '누가 맡는지도 붙여 줘', [], true)
    const steered = text(draw(store))
    expect(lines(draw(store))).toEqual(['입력 중'])
    expect(steered.indexOf('회의록부터')).toBeLessThan(steered.indexOf('누가 맡는지도'))
    expect(steered.indexOf('누가 맡는지도')).toBeLessThan(steered.indexOf('입력 중'))
    store.handleEvent({ type: 'chat:first', channel, id: 'f-club', key: 'first:f-club', text: '회의록부터 펼쳐 볼게요.' })
    store.handleEvent({ type: 'bot:step', channel, line: 'read_file: 동아리 회의록.md' })
    expect(text(draw(store)).indexOf('회의록부터')).toBeLessThan(text(draw(store)).indexOf('누가 맡는지도'))
    expect(lines(draw(store))).toHaveLength(1)
    store.handleEvent({ type: 'chat:done', channel, text: '정해진 건 세 가지예요. 회비는 민서, 장소는 태오가 맡아요.' })
    await vi.waitFor(() => expect(store.thread(id).busy).toBe(false))
    const done = text(draw(store))
    expect(lines(draw(store))).toEqual([])
    expect(done.indexOf('회의록부터')).toBeLessThan(done.indexOf('누가 맡는지도'))
    expect(done.indexOf('누가 맡는지도')).toBeLessThan(done.indexOf('정해진 건 세 가지예요.'))
    const reread = createBotThreads()
    reread.load(id, store.thread(id).messages)
    const back = text(draw(reread))
    expect(back.indexOf('회의록부터')).toBeLessThan(back.indexOf('누가 맡는지도'))
    expect(back.indexOf('누가 맡는지도')).toBeLessThan(back.indexOf('정해진 건 세 가지예요.'))
  })

  it('keeps the kept first line above every message sent after it, in the order they were sent, and the answer lands below those messages', () => {
    const store = createBotThreads()
    store.begin(id, '이사 업체 견적 세 군데 받아 줘')
    store.noteUser(id, '포장 이사로', [], true)
    store.handleEvent({ type: 'chat:token', channel, text: '견적 사이트부터 볼게요.' })
    store.noteUser(id, '날짜는 다음 달 말', [], true)
    store.noteUser(id, '엘리베이터 있어', [], true)
    const shown = text(draw(store))
    const places = ['포장 이사로', '견적 사이트부터', '날짜는 다음 달 말', '엘리베이터 있어', '입력 중'].map(one => shown.indexOf(one))
    expect(places[0]).toBeGreaterThan(-1)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    store.handleEvent({ type: 'chat:first', channel, id: 't-m', key: 'first:t-m', text: '견적 사이트부터 볼게요.' })
    store.handleEvent({ type: 'chat:done', channel, text: '세 곳 견적을 모았어요.' })
    const next = text(draw(store))
    const order = ['포장 이사로', '견적 사이트부터', '날짜는 다음 달 말', '엘리베이터 있어', '세 곳 견적을 모았어요.'].map(one => next.indexOf(one))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it.each([
    ['the first words of a turn', () => { const store = createBotThreads(); store.begin(id, '주차장 월 정기권 가격 비교해 줘'); return store }],
    ['the answer after a step', working],
    ['the answer after a message sent mid-work', () => { const store = createBotThreads(); store.begin(id, '주말 캠핑 장비 목록 짜 줘'); store.noteUser(id, '텐트는 빼고', [], true); return store }],
  ])('never holds back words that arrived before the turn ends: %s', async (_, reach) => {
    const live = reach()
    const words = '세 곳을 비교하면 이래요.'
    live.handleEvent({ type: 'chat:token', channel, text: words })
    await vi.waitFor(() => expect(live.thread(id).messages.at(-1)?.text).toBe(words))
    expect(live.thread(id).busy).toBe(true)
    expect(text(draw(live))).toContain(words)
    expect(lines(draw(live))).toHaveLength(1)
  })

  it('stays while the bot keeps working after a finished reply, until the work ends', async () => {
    const store = createBotThreads()
    store.begin(id, '이번 달 출장비 정산 맡겨 줘')
    store.handleEvent({ type: 'chat:done', channel, text: '정산은 바다한테 맡겼어요.' })
    await vi.waitFor(() => expect(store.thread(id).busy).toBe(false))
    store.handleEvent({ type: 'bot:working', channel, working: true })
    store.handleEvent({ type: 'bot:step', channel, line: 'search_web: 출장비 기준' })
    await vi.waitFor(() => expect(lines(draw(store))).toHaveLength(1))
    expect(text(draw(store))).toContain('정산은 바다한테 맡겼어요.')
    store.handleEvent({ type: 'bot:working', channel, working: false })
    await vi.waitFor(() => expect(lines(draw(store))).toEqual([]))
  })

  it('adds no host line to a turn that ended with no answer, never a stop it did not have, live and read back: its kept first line stays and its later sentences never show', async () => {
    const store = createBotThreads()
    store.begin(id, '지난달 택시 영수증 합계 내줘')
    store.handleEvent({ type: 'chat:token', channel, text: ack })
    store.handleEvent({ type: 'chat:first', channel, id: 't-a', key: 'first:t-a', text: ack })
    for (const said of narration) store.handleEvent({ type: 'bot:step', channel, line: `said: ${said}` })
    store.handleEvent({ type: 'bot:working', channel, working: false })
    await vi.waitFor(() => expect(store.thread(id).busy).toBe(false))
    const live = draw(store)
    expect(lines(live)).toEqual([])
    expect(text(live).split(ack)).toHaveLength(2)
    expect(text(live)).not.toContain('답을 받지 못하고 끝났어요.')
    expect(text(live)).not.toContain('멈췄어요.')
    for (const hidden of narration) expect(live).not.toContain(hidden)
    const saved = createBotThreads()
    saved.load(id, [
      { role: 'user', text: '우리 동네 분리수거 요일 알려줘' },
      { role: 'assistant', text: '구청 안내부터 찾아볼게요.', key: 'first:t-b' },
      { role: 'user', text: '아니 그냥 내일 날씨나 알려줘' },
      { role: 'assistant', text: '내일은 맑아요.' },
      { role: 'user', text: '모레 약속 장소 근처 주차장도 봐줘' },
      { role: 'assistant', text: '지도에서 주차장 볼게요.', key: 'first:t-c' },
    ])
    const html = draw(saved)
    const order = ['구청 안내부터 찾아볼게요.', '내일은 맑아요.', '지도에서 주차장 볼게요.'].map(one => text(html).indexOf(one))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(html.match(/class="bubble-msg assistant"/g)).toHaveLength(3)
    expect(text(html)).not.toContain('답을 받지 못하고 끝났어요.')
    expect(text(html)).not.toContain('멈췄어요.')
    expect(lines(html)).toEqual([])
  })

  it('draws a saved turn exactly as stored after its first line: another bot\'s answer, a stop, or an error, and adds no host line', () => {
    const store = createBotThreads(), mate = { id: 'bot-mate', name: '바다' }
    store.load(id, [
      { role: 'user', text: '이번 달 관리비 고지서 정리해 줘' },
      { role: 'assistant', text: '바다한테 고지서 넘길게요.', key: 'first:t-d' },
      { role: 'assistant', text: '관리비는 21만 4천 원이에요.', by: mate },
      { role: 'user', text: '작년 건강검진 결과도 찾아줘' },
      { role: 'assistant', text: '메일함부터 볼게요.', key: 'first:t-e' },
      { role: 'assistant', text: '멈췄어요.' },
      { role: 'user', text: '그럼 택배 조회해 줘' },
      { role: 'assistant', text: '송장 번호부터 볼게요.', key: 'first:t-f' },
      { role: 'assistant', text: 'HTTP 503', error: true },
    ])
    const html = draw(store)
    const order = ['바다한테 고지서 넘길게요.', '관리비는 21만 4천 원이에요.', '메일함부터 볼게요.', '멈췄어요.', '송장 번호부터 볼게요.'].map(one => text(html).indexOf(one))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(text(html).match(/멈췄어요\./g)).toHaveLength(1)
    expect(html.match(/data-testid="bubble-failed"/g)).toHaveLength(1)
    expect(text(html)).not.toContain('답을 받지 못하고 끝났어요.')
  })

  it('keeps an in-between sentence hidden while the same bot is still working after a new message', async () => {
    const store = working()
    store.noteUser(id, '그거 말고 이번 달 것도 봐줘')
    const html = draw(store)
    expect(lines(html)).toHaveLength(1)
    for (const hidden of [ack, ...narration]) expect(html).not.toContain(hidden)
    expect(text(html)).not.toContain('멈췄어요.')
  })

  it('shows one line for a called-in bot working in a room that is otherwise idle, never its sentence, gone when it answers', async () => {
    const store = createBotThreads(), mate = { id: 'bot-mate', name: '바다' }
    store.load(id, [{ role: 'user', text: '@바다 이번 주 분리수거 날짜 알려줘' }])
    store.handleEvent({ type: 'chat:token', channel, by: mate, text: '' })
    expect(store.thread(id).busy).toBe(false)
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['입력 중']))
    expect(names(draw(store))).toEqual(['바다'])
    expect(draw(store)).not.toContain('구청 공지부터 볼게요.')
    expect(draw(store)).not.toContain('bubble-msg assistant')
    store.handleEvent({ type: 'chat:done', channel, by: mate, text: '이번 주는 목요일이에요.' })
    await vi.waitFor(() => expect(lines(draw(store))).toEqual([]))
    expect(text(draw(store))).toContain('이번 주는 목요일이에요.')
    expect(text(draw(store))).not.toContain('구청 공지부터 볼게요.')
  })

  it('names every bot working at once on the one line, never a sentence of theirs, while the room\'s own bot works too', async () => {
    const store = working(), mates = [{ id: 'bot-river', name: '강' }, { id: 'bot-hill', name: '언덕' }]
    for (const mate of mates) {
      store.handleEvent({ type: 'chat:token', channel, by: mate, text: '' })
    }
    expect(store.thread(id).busy).toBe(true)
    const html = draw(store)
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['작업 중']))
    expect(names(html)).toEqual(['하늘 외 2명'])
    for (const hidden of [ack, ...narration, ...mates.map(mate => `${mate.name} 쪽 자료부터 모을게요.`)]) expect(html).not.toContain(hidden)
    store.handleEvent({ type: 'chat:done', channel, by: mates[0], text: '강 쪽은 세 건이에요.' })
    await vi.waitFor(() => expect(names(draw(store))).toEqual(['하늘, 언덕']))
    expect(text(draw(store))).toContain('강 쪽은 세 건이에요.')
  })

  it('names the page the bot is on, from an address or a title, also while it reads the page it opened', async () => {
    const store = createBotThreads()
    store.begin(id, '다음 주 회의 일정 봐줘')
    store.handleEvent({ type: 'bot:step', channel, line: 'open_page: https://www.calendar.example.org/week?id=3' })
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['“calendar.example.org” 여는 중']))
    store.handleEvent({ type: 'bot:step', channel, line: 'read_open_page: 회의' })
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['“calendar.example.org” 읽는 중']))
    store.handleEvent({ type: 'bot:step', channel, line: 'open_page: Team Shared Calendar Board' })
    await vi.waitFor(() => expect(lines(draw(store))).toEqual(['“Team Shared Calendar Board” 여는 중']))
  })

  it('reads older saved turns the same way: the first line and the answer, never their stored steps or in-between sentences', () => {
    const store = createBotThreads()
    store.load(id, [
      { role: 'user', text: '창고 재고 세어 줘' },
      { role: 'assistant', text: '재고표부터 열게요.', key: 'first:t-g' },
      { role: 'assistant', text: '모두 128개예요.', work: ['said: 시트가 두 개라 둘 다 볼게요.', 'read_file: 재고.xlsx', 'said: 두 번째 시트도 열었어요.', 'you: 반품 칸은 빼줘', 'said: 다 셌어요.', 'excel_read: 재고.xlsx'] },
    ])
    const html = draw(store)
    expect(text(html).indexOf('재고표부터 열게요.')).toBeGreaterThan(-1)
    expect(text(html).indexOf('재고표부터 열게요.')).toBeLessThan(text(html).indexOf('모두 128개예요.'))
    expect(html.match(/class="bubble-msg assistant"/g)).toHaveLength(2)
    for (const hidden of ['시트가 두 개라', '두 번째 시트도', '반품 칸은', '다 셌어요', 'read_file', 'excel_read', '재고.xlsx']) expect(html).not.toContain(hidden)
    expect(lines(html)).toEqual([])
  })
})
