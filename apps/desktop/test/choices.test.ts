import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatAsk, type AgentTool, type Engine, type ToolSessionJob } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { Choices, openChoices } from '../src/renderer/src/components/Choices.js'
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

describe('chips in the renderer', () => {
  const asked: BotMessage = { role: 'assistant', text: '언제 받으실래요?', options: ['오전', '오후'] }
  it('show only under the room\'s open question', () => {
    expect(openChoices([{ role: 'user', text: '보내줘' }, asked], false)).toEqual(['오전', '오후'])
    expect(openChoices([asked], true)).toEqual([])
    expect(openChoices([asked, { role: 'user', text: '오후' }], false)).toEqual([])
    expect(openChoices([asked, { role: 'assistant', text: '오후에 보낼게요.' }], false)).toEqual([])
    expect(openChoices([{ role: 'assistant', text: '언제 받으실래요?\n\n- 오전\n- 오후' }], false)).toEqual([])
  })

  it('a tap sends that option\'s text and nothing else', () => {
    const pick = vi.fn()
    const chips = Choices({ options: ['오전', '오후'], onPick: pick }) as { props: { children: { props: { onClick(): void; children: string } }[] } }
    expect(chips.props.children.map(chip => chip.props.children)).toEqual(['오전', '오후'])
    chips.props.children[1]!.props.onClick()
    expect(pick).toHaveBeenCalledExactlyOnceWith('오후')
    expect(Choices({ options: [], onPick: pick })).toBeNull()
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
