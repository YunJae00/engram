import { describe, expect, it, vi } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { runToolSession } from '../src/agent-session.js'
import { pageTools } from '../src/bot-page-tools.js'
import { desktopTools } from '../src/desktop-tools.js'
import { quietDesktopTools } from '../src/desktop-quiet-tools.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'
import { heldForPerson, jobEnded, READER, readBack, readerOf, sent, typedFor, typedUnsent } from '../src/people-text.js'
import { unwrapped } from './outside-text.js'

const NOTE = '집주인님, 이번 달 관리비는 25일에 보낼게요.'

describe('text typed for another person is held on its surface until something clears it', () => {
  it('holds people text on its own surface and lane only', () => {
    typedFor('lane-a', 'Messenger', 'people', NOTE, 'c3')
    expect(heldForPerson('lane-a', 'Messenger')).toBe(true)
    expect(heldForPerson('lane-b', 'Messenger')).toBe(false)
    typedFor('lane-c', 'Messenger', 'people', NOTE)
    expect(heldForPerson('lane-c', 'Inventory')).toBe(false)
    expect(heldForPerson('lane-c', 'Messenger')).toBe(false)
  })

  it('a parts search typed for the program holds nothing, and setting the same field for the program clears the hold while another field leaves it', () => {
    typedFor('lane-d', 'Inventory', 'app', 'M8 볼트')
    expect(heldForPerson('lane-d', 'Inventory')).toBe(false)
    typedFor('lane-d', 'Messenger', 'people', NOTE, 'c3')
    typedFor('lane-d', 'Messenger', 'app', '관리비', 'c7')
    expect(heldForPerson('lane-d', 'Messenger')).toBe(true)
    typedFor('lane-d', 'Messenger', 'app', '관리비', 'c3')
    expect(heldForPerson('lane-d', 'Messenger')).toBe(false)
  })

  it('a read that still shows the words keeps the hold, one that shows them gone clears it, and the end of the job clears it', () => {
    typedFor('lane-e', 'Messenger', 'people', NOTE)
    readBack('lane-e', 'Messenger', `{"value":${JSON.stringify(NOTE)}}`)
    readBack('lane-e', 'Notes', 'nothing here')
    expect(heldForPerson('lane-e', 'Messenger')).toBe(true)
    readBack('lane-e', 'Messenger', '{"value":""}')
    expect(heldForPerson('lane-e', 'Messenger')).toBe(false)
    typedFor('lane-e', 'Messenger', 'people', NOTE)
    jobEnded('lane-e')
    expect(heldForPerson('lane-e', 'Messenger')).toBe(false)
  })

  it('anything typed stays unsent for the lane until a send goes through, whoever it was for', () => {
    expect(typedUnsent('lane-f')).toBe(false)
    typedFor('lane-f', 'Inventory', 'app', 'M8 볼트')
    expect(typedUnsent('lane-f')).toBe(true)
    jobEnded('lane-f')
    expect(typedUnsent('lane-f')).toBe(true)
    sent('lane-f')
    expect(typedUnsent('lane-f')).toBe(false)
  })

  it('reads only the two readers the argument offers', () => {
    expect([readerOf('people'), readerOf('app'), readerOf('friend'), readerOf(undefined)]).toEqual(['people', 'app', undefined, undefined])
    expect(READER.enum).toEqual(['people', 'app'])
  })
})

const SNAP = 'b'.repeat(32)
const run = (tools: AgentTool[], name: string, args: Record<string, unknown>) => tools.find(one => one.name === name)!.run(args, { task: '댓글 달아줘' })

describe('every typing tool needs to know who the words are for', () => {
  it('without reader nothing reaches the app or the page, on the page, the quiet app and the hands tools', async () => {
    const typeText = vi.fn(async () => ({ ok: true })), set = vi.fn(async () => '{}'), act = vi.fn(async () => '{}'), sequence = vi.fn(async () => '{}')
    const page = pageTools({}, { fetchPage: vi.fn(), readOpen: async () => ({ url: 'https://club.test', title: '모임', text: '댓글' }), press: vi.fn(), typeText, choose: vi.fn(), pressKey: vi.fn() })
    const quiet = quietDesktopTools({ scan: vi.fn(), set, press: vi.fn(), text: vi.fn() })
    const hands = desktopTools({ read: vi.fn(), act, sequence })
    expect(await run(page, 'type_text', { target: '댓글', text: '잘 봤어요' })).toContain('reader')
    expect(String(await run(page, 'page_steps', { steps: [{ do: 'type', target: '댓글', text: '잘 봤어요' }] }))).toContain('reader')
    expect(await run(quiet, 'app_set', { app: 'Inventory', snapshot: SNAP, control: 'c2', text: 'M8 볼트' })).toContain('reader')
    await expect(run(hands, 'desktop_action', { kind: 'type', snapshot: 'fresh', text: '잘 봤어요' })).rejects.toThrow(/reader/)
    await expect(run(hands, 'desktop_action', { kind: 'replace', snapshot: 'fresh', element: 'e1', expected: '', text: '잘 봤어요' })).rejects.toThrow(/reader/)
    await expect(run(hands, 'desktop_sequence', { snapshot: 'fresh', actions: [{ kind: 'click', element: 'e1' }, { kind: 'type', text: '잘 봤어요' }] })).rejects.toThrow(/reader/)
    for (const one of [typeText, set, act, sequence]) expect(one).not.toHaveBeenCalled()
    await run(page, 'type_text', { target: '댓글', text: '잘 봤어요', reader: 'people' })
    await run(quiet, 'app_set', { app: 'Inventory', snapshot: SNAP, control: 'c2', text: 'M8 볼트', reader: 'app' })
    await run(hands, 'desktop_action', { kind: 'type', snapshot: 'fresh', text: '잘 봤어요', reader: 'people' })
    expect(typeText).toHaveBeenCalledWith('댓글', '잘 봤어요', false, undefined, 'people')
    expect(set).toHaveBeenCalledWith('Inventory', SNAP, 'c2', 'M8 볼트', undefined, 'app', expect.anything())
    expect(act).toHaveBeenCalledWith({ kind: 'type', snapshot: 'fresh', text: '잘 봤어요', reader: 'people' }, expect.anything())
  })

  it('a session where the model types a comment for people and presses post ends with the words unsent and the model\'s own reply, and no host line', async () => {
    const press = vi.fn(async () => ({ ok: false, refused: '올리기', left: true as const }))
    const page = pageTools({}, { fetchPage: vi.fn(), readOpen: async () => ({ url: 'https://club.test', title: '모임', text: '잘 봤어요' }), press, typeText: async () => ({ ok: true }), choose: vi.fn(), pressKey: vi.fn() })
    const seen: string[] = []
    const engine = { id: 'mock', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } },
      runTools: async (job: ToolSessionJob) => {
        const steps = job.tools.find(one => one.name === 'page_steps')!
        const out = await steps.run({ steps: [{ do: 'type', target: '댓글', text: '잘 봤어요', reader: 'people' }, { do: 'press', target: '올리기' }] })
        seen.push(unwrapped(typeof out === 'string' ? out : out.text))
        return { answer: '댓글 칸에 써 뒀어요. 올리기만 누르시면 돼요.' }
      } } as unknown as Engine
    const result = await runToolSession({ engine, workdir: 'C:/tmp' as EngineCwd, tools: page }, '모임 글에 댓글 써줘', { guided: false })
    expect(press).toHaveBeenCalledOnce()
    expect(seen[0]).toContain('left_for_person: "올리기" was not pressed')
    expect(result.answer).toBe('댓글 칸에 써 뒀어요. 올리기만 누르시면 돼요.')
  })
})
