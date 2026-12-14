import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatAsk, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { ChoiceCard } from '../src/renderer/src/components/Choices.js'
import { roomDecision, type RoomDecision } from '../src/shared/task-waits.js'
import { botChannel, createBotThreads, type BotMessage } from '../src/renderer/src/lib/botThreads.js'

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine
const ask: AgentTool = { name: 'ask_person', effect: 'act', description: 'ask', argsSchema: { type: 'object' }, acts: false, run: async args => formatAsk(String(args['question']), args['options'] as string[]) }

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

describe('chips in the renderer', () => {
  const asked: BotMessage = { id: 'q1', role: 'assistant', text: '언제 받으실래요?', options: ['오전', '오후'] }
  it('show only under the room\'s open question', () => {
    const open = (messages: readonly BotMessage[], busy: boolean): string[] => roomDecision({ id: 'room', busy }, messages, [], 0)?.options ?? []
    expect(open([{ role: 'user', text: '보내줘' }, asked], false)).toEqual(['오전', '오후'])
    expect(open([asked], true)).toEqual([])
    expect(open([asked, { role: 'user', text: '오후' }], false)).toEqual([])
    expect(open([asked, { role: 'assistant', text: '오후에 보낼게요.' }], false)).toEqual([])
    expect(open([{ role: 'assistant', text: '언제 받으실래요?\n\n- 오전\n- 오후' }], false)).toEqual([])
  })

  it('a tap sends that option\'s text and nothing else', () => {
    const pick = vi.fn()
    const decision = (options: string[]): RoomDecision => ({ id: 'choice:room:2', ...(options.length ? { choice: 'choice:room:2' } : {}), room: 'room', kind: 'choice', question: asked.text, options, actionable: true })
    const card = ChoiceCard({ decision: decision(['오전', '오후']), lang: 'ko', entered: false, onPick: pick }) as unknown as { props: { children: { props: { children: { props: { onClick(): void; children: unknown[] } }[] } } } }
    const chips = card.props.children.props.children
    expect(chips.map(chip => chip.props.children.at(-1))).toEqual(['오전', '오후'])
    chips[1]!.props.onClick()
    expect(pick).toHaveBeenCalledExactlyOnceWith('오후')
    expect(ChoiceCard({ decision: decision([]), lang: 'ko', entered: false, onPick: pick })).toBeNull()
  })

  it('a live question and a reloaded one both carry their options on the row', () => {
    const threads = createBotThreads('room')
    threads.load('room', [{ role: 'user', text: '보내줘', at: '1' }, { id: 'stored-1', role: 'assistant', text: '언제 받으실래요?', at: '2', options: ['오전', '오후'] }])
    expect(threads.thread('room').messages.at(-1)).toMatchObject({ id: 'stored-1', options: ['오전', '오후'] })
    threads.begin('room', '꽃 하나 더')
    threads.handleEvent({ type: 'chat:done', channel: botChannel('room'), text: '색은요?', id: 'stored-2', options: ['흰색', '분홍'] })
    expect(threads.thread('room').messages.at(-1)).toMatchObject({ id: 'stored-2', text: '색은요?', options: ['흰색', '분홍'] })
    const live = roomDecision({ id: 'room', busy: false }, threads.thread('room').messages, [], 0)!.choice
    threads.load('room', [{ role: 'user', text: '보내줘', at: '1' }, { id: 'stored-1', role: 'assistant', text: '언제 받으실래요?', at: '2', options: ['오전', '오후'] }, { role: 'user', text: '꽃 하나 더', at: '3' }, { id: 'stored-2', role: 'assistant', text: '색은요?', at: '4', options: ['흰색', '분홍'] }])
    expect(roomDecision({ id: 'room', busy: false }, threads.thread('room').messages, [], 0)!.choice).toBe(live)
    expect(live).toBe('choice:room:stored-2')
  })
})
