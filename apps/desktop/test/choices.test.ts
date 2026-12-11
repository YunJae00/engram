import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { formatAsk, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { answeredWith, choiceCommand, Choices, openChoices } from '../src/renderer/src/components/Choices.js'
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
    await answer(world, '오후', { tools: [ask] })
    expect(told).toContain('You: 언제 받으실래요?\n\n- 오전\n- 오후')
  })
})

describe('the choice card', () => {
  const asked: BotMessage = { role: 'assistant', text: '언제 받으실래요?', options: ['오전', '오후'] }
  const card = (options: readonly string[], question = '언제 받으실래요?') => renderToStaticMarkup(createElement(Choices, { room: 'room', question, options, loaded: true, draft: '', lang: 'ko', onPick: () => undefined, focusComposer: () => undefined }))
  it('a question is answered only by the message that came straight after it, past any side remark', () => {
    const asked: BotMessage = { role: 'assistant', text: '어느 지점으로 할까요?', options: ['강남점', '판교점'] }
    expect(answeredWith([asked, { role: 'user', text: '판교점' }], 0)).toBe('판교점')
    expect(answeredWith([asked, { role: 'user', text: '참 우산 챙겨', aside: true }, { role: 'user', text: '강남점' }], 0)).toBe('강남점')
    expect(answeredWith([asked, { role: 'assistant', text: '내일 다시 여쭤볼게요.' }, { role: 'user', text: '주말 날씨 어때?' }], 0)).toBeUndefined()
    expect(answeredWith([asked], 0)).toBeUndefined()
    expect(answeredWith([{ role: 'assistant', text: '보냈어요.' }, { role: 'user', text: '고마워' }], 0)).toBeUndefined()
  })

  it('shows only under the room\'s open question', () => {
    expect(openChoices([{ role: 'user', text: '보내줘' }, asked], false)).toEqual(['오전', '오후'])
    expect(openChoices([asked], true)).toEqual([])
    expect(openChoices([asked, { role: 'user', text: '오후' }], false)).toEqual([])
    expect(openChoices([asked, { role: 'assistant', text: '오후에 보낼게요.' }], false)).toEqual([])
    expect(openChoices([{ role: 'assistant', text: '언제 받으실래요?\n\n- 오전\n- 오후' }], false)).toEqual([])
  })

  it('renders two, three and four options, and a long label in full, as buttons', () => {
    for (const options of [['오전', '오후'], ['오전', '오후', '저녁'], ['오전', '오후', '저녁', '밤']]) {
      const html = card(options)
      expect(html).toContain('role="group"')
      expect([...html.matchAll(/class="decision-option"[^>]*>([^<]*)</g)].map(match => match[1])).toEqual(options)
    }
    const long = '이 라벨은 한 줄을 넘어 버튼 안에서 이어집니다 오늘 오후'
    expect(card([long, '짧게'])).toContain(long)
    expect(card([])).toBe('')
  })

  it('number keys, arrows and enter choose that option\'s exact text', () => {
    const options = ['오전', '오후', '저녁', '밤']
    const chosen = (list: string[], key: string, index: number) => { const at = choiceCommand(key, list.length, index).pick; return at === undefined ? undefined : list[at] }
    expect([1, 2, 3, 4].map(n => chosen(options, String(n), 0))).toEqual(options)
    expect(choiceCommand('5', 4, 0)).toEqual({})
    const team = ['지우', '서연', '도윤', '하린', '민호', '예준']
    expect([1, 2, 3, 4, 5, 6].map(n => chosen(team, String(n), -1))).toEqual(team)
    expect(choiceCommand('7', 6, 0)).toEqual({})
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
