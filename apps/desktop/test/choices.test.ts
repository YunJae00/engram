import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatAsk, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { DECISION_BUTTON_LIMIT } from '../../../packages/core/src/ask.js'
import { answer, openWorld } from '../src/main/answer.js'
import { answeredWith, cardOptions, choiceCard, choiceCommand, Choices, openAskAt, openChoiceAt, roomPin } from '../src/renderer/src/components/Choices.js'

const openChoices = (messages: readonly BotMessage[], busy: boolean): string[] => cardOptions(messages[openChoiceAt(messages, busy)])
import { botChannel, createBotThreads, type BotMessage } from '../src/renderer/src/lib/botThreads.js'

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine
const ask: AgentTool = { name: 'ask_person', description: 'ask', argsSchema: { type: 'object' }, acts: false, run: async args => formatAsk(String(args['question']), args['options'] as string[]) }

describe('a question\'s options are kept on its row', () => {
  it('stores the question alone with its options, and the next turn reads them under the question', async () => {
    let told = ''
    const engine = fake(async job => {
      told = job.system + job.opening + job.prompt
      if (job.prompt.includes('보내줘')) { await job.tools.find(one => one.name === 'ask_person')!.run({ question: '언제 받으실래요?', options: ['오전', '오후'] }); return '' }
      return '오후에 보낼게요.'
    })
    const dir = await mkdtemp(join(tmpdir(), 'choices-')); scratch.push(dir)
    const world = await openWorld(dir, engine)
    await answer(world, '수국 꽃다발 집으로 보내줘', { tools: [ask] })
    expect(world.history.at(-1)).toMatchObject({ role: 'assistant', text: '언제 받으실래요?', options: ['오전', '오후'] })
    await answer(world, '오후', { tools: [ask], askAnswer: 'typed' })
    expect(told).toContain('The person answered "오후" to the preceding question (typed freely)')
    expect(told.split('언제 받으실래요?')).toHaveLength(2)
    expect(told.split('The person answered "오후"')).toHaveLength(2)
  })
})

describe('the choice card', () => {
  const asked: BotMessage = { role: 'assistant', text: '언제 받으실래요?', options: ['오전', '오후'] }
  const card = (options: readonly string[], question = '언제 받으실래요?') => renderToStaticMarkup(createElement(Choices, { room: 'room', entered: false, question, options, draft: '', lang: 'ko', onPick: () => undefined, focusComposer: () => undefined }))
  it('a question is answered only by the message that came straight after it, past any side remark', () => {
    const asked: BotMessage = { role: 'assistant', text: '어느 지점으로 할까요?', options: ['강남점', '판교점'] }
    expect(answeredWith([asked, { role: 'user', text: '판교점', askAnswer: 'picked' }], 0)).toBe('판교점')
    expect(answeredWith([asked, { role: 'user', text: '참 우산 챙겨', aside: true }, { role: 'user', text: '강남점', askAnswer: 'typed' }], 0)).toBe('강남점')
    expect(answeredWith([asked, { role: 'assistant', text: '내일 다시 여쭤볼게요.' }, { role: 'user', text: '주말 날씨 어때?' }], 0)).toBeUndefined()
    expect(answeredWith([asked], 0)).toBeUndefined()
    expect(answeredWith([{ role: 'assistant', text: '보냈어요.' }, { role: 'user', text: '고마워' }], 0)).toBeUndefined()
  })

  it('a later question with the same options is a new card, so it opens and takes focus like the first', () => {
    const first = choiceCard('어느 지점으로 할까요?', ['강남점', '판교점'])
    const later = choiceCard('반납은 어디로 할까요?', ['강남점', '판교점'])
    expect(first).not.toBe('')
    expect(later).not.toBe(first)
    expect(choiceCard('어느 지점으로 할까요?', ['강남점', '판교점'])).toBe(first)
    expect(choiceCard('어느 지점으로 할까요?', [])).not.toBe(first)
    expect(choiceCard('어느 지점으로 할까요?', [])).not.toBe('')
    expect(choiceCard('', [])).toBe('')
  })

  it('shows only under the room\'s open question', () => {
    expect(openChoices([{ role: 'user', text: '보내줘' }, asked], false)).toEqual(['오전', '오후'])
    expect(openChoices([asked], true)).toEqual([])
    expect(openChoices([asked, { role: 'user', text: '오후' }], false)).toEqual([])
    expect(openChoices([asked, { role: 'assistant', text: '오후에 보낼게요.' }], false)).toEqual([])
    expect(openChoices([{ role: 'assistant', text: '언제 받으실래요?\n\n- 오전\n- 오후' }], false)).toEqual([])
    const typed: BotMessage = { role: 'assistant', text: '받는 분 성함이 뭐예요?', question: true }
    expect(openAskAt([{ role: 'user', text: '보내줘' }, typed], false)).toBe(1)
    expect(openChoices([typed], false)).toEqual([])
    expect(openAskAt([typed], true)).toBe(-1)
    expect(openAskAt([typed, { role: 'user', text: '김하늘' }], false)).toBe(-1)
    expect(openAskAt([{ role: 'assistant', text: '보냈어요.' }], false)).toBe(-1)
  })

  it('opens a live card with every option a question offered, however many', () => {
    const offered = ['하늘', '도담', '여름', '나무', '이슬', '바람']
    const stored = (count: number): BotMessage => ({ role: 'assistant', text: '누가 물 줄까요?', options: offered.slice(0, count) })
    expect(openChoices([stored(4)], false)).toEqual(offered.slice(0, 4))
    expect(openChoices([stored(5)], false)).toEqual(offered.slice(0, 5))
    expect(openChoices([stored(6)], false)).toEqual(offered)
    expect(openAskAt([stored(6)], false)).toBe(0)
    expect(answeredWith([stored(6), { role: 'user', text: '이슬', askAnswer: 'typed' }], 0)).toBe('이슬')
    const slot = roomPin([stored(6)], false, null, false, false, { draft: '', onPick: () => undefined, focusComposer: () => undefined }).slot!
    expect(slot.options).toEqual(offered)
    expect(slot.question).toBe('누가 물 줄까요?')
    expect(card(offered, slot.question)).toContain('이슬 · 바람')
    expect(card(offered, '누가 물 줄까요?').match(/class="decision-option"/g)).toHaveLength(DECISION_BUTTON_LIMIT)
  })

  it('renders two, three and four options, and a long label in full, as buttons', () => {
    for (const options of [['오전', '오후'], ['오전', '오후', '저녁'], ['오전', '오후', '저녁', '밤']]) {
      const html = card(options)
      expect(html).toContain('role="group"')
      expect([...html.matchAll(/class="decision-option"[^>]*>([^<]*)</g)].map(match => match[1])).toEqual(options)
    }
    const long = '이 라벨은 한 줄을 넘어 버튼 안에서 이어집니다 오늘 오후'
    expect(card([long, '짧게'])).toContain(long)
    const typed = card([])
    expect(typed).toContain('role="group"')
    expect(typed).toContain('아래 입력창에 답해 주시면 이어서 할게요.')
    expect(typed).not.toContain('decision-option')
    expect(roomPin([{ role: 'user', text: '보내줘' }, { role: 'assistant', text: '보냈어요.' }], false, null, false, false, { draft: '', onPick: () => undefined, focusComposer: () => undefined }).slot).toBeUndefined()
  })

  it('number keys, arrows and enter choose that option\'s exact text', () => {
    const options = ['오전', '오후', '저녁', '밤']
    const chosen = (list: string[], key: string, index: number) => { const at = choiceCommand(key, list.length, index).pick; return at === undefined ? undefined : list[at] }
    expect([1, 2, 3, 4].map(n => chosen(options, String(n), 0))).toEqual(options)
    expect(choiceCommand('5', 4, 0)).toEqual({})
    expect(choiceCommand('5', 6, 0)).toEqual({})
    expect(choiceCommand('ArrowDown', 4, 0).move).toBe(1)
    expect(choiceCommand('ArrowUp', 4, 0).move).toBe(3)
    expect(choiceCommand('ArrowRight', 4, 1).move).toBe(2)
    expect(choiceCommand('ArrowLeft', 4, 0).move).toBe(3)
    expect(chosen(options, 'Enter', 2)).toBe('저녁')
    expect(choiceCommand('Escape', 4, 1)).toEqual({ exit: true })
    expect(chosen(options, 'Enter', -1)).toBeUndefined()
  })

  it('a live question and a reloaded one both carry their options on the row', () => {
    const threads = createBotThreads('room')
    threads.load('room', [{ role: 'user', text: '보내줘', at: '1' }, { role: 'assistant', text: '언제 받으실래요?', at: '2', options: ['오전', '오후'] }])
    expect(threads.thread('room').messages.at(-1)?.options).toEqual(['오전', '오후'])
    threads.begin('room', '꽃 하나 더')
    threads.handleEvent({ type: 'chat:done', channel: botChannel('room'), text: '색은요?', options: ['흰색', '분홍'] })
    expect(threads.thread('room').messages.at(-1)).toMatchObject({ text: '색은요?', options: ['흰색', '분홍'] })
  })
})
