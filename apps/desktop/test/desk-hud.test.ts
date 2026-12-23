import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DelegatedTask } from 'core'
import type { EngramEvent } from '../src/shared/types.js'

const fake = vi.hoisted(() => ({
  tasks: [] as unknown[],
  shown: [] as unknown[],
  taps: [] as ((event: unknown) => void)[],
}))
vi.mock('core', async (original) => ({ ...await original<typeof import('core')>(), listTasks: vi.fn(async () => fake.tasks) }))
vi.mock('../src/main/desktop-overlay.js', () => ({ showDeskHud: (hud: unknown) => fake.shown.push(hud) }))
vi.mock('../src/main/engine-health.js', () => ({ tapBroadcast: (tap: (event: unknown) => void) => { fake.taps.push(tap); return () => undefined } }))

type Hud = typeof import('../src/main/desk-hud.js') & typeof import('../src/main/desk-ends.js')
let hud: Hud

const card = (id: string, extra: Record<string, unknown> = {}) => ({ id, words: 'Allow "Send" in "Ledger"? Sending: weekly totals. This may send or change data.', url: `engram://app/Ledger#Send`, host: '', at: `2026-12-21T01:00:0${id.at(-1)}.000Z`, ...extra })
const job = (approvals: unknown[], extra: Record<string, unknown> = {}): DelegatedTask => ({ id: 't1', botId: 'b1', goal: '장부 앱에 주간 합계 넣고 보내줘', state: 'running', approvals, ...extra }) as unknown as DelegatedTask
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve() }
const tell = (event: EngramEvent): void => { for (const tap of fake.taps) tap(event) }

beforeEach(async () => {
  vi.resetModules()
  fake.tasks = []
  fake.shown = []
  fake.taps = []
  hud = { ...await import('../src/main/desk-hud.js'), ...await import('../src/main/desk-ends.js') }
})

describe('desk hud state', () => {
  it('is null with nothing stored and while a run is only working', () => {
    expect(hud.deskHud([], new Map())).toBeNull()
    expect(hud.deskHud([job([])], new Map())).toBeNull()
  })

  it('shows the open app card of a job with its own words, ids and the thread language', () => {
    expect(hud.deskHud([job([card('a1')])], new Map())).toEqual({ lane: 'bot-b1', kind: 'confirm', text: card('a1').words, card: { task: 't1', id: 'a1', lang: 'ko' } })
    expect(hud.deskHud([job([card('a1')], { goal: 'Put the weekly totals in Ledger and send them' })], new Map())?.card?.lang).toBe('en')
  })

  it('shows the newest open app card and never another kind of card', () => {
    expect(hud.deskHud([job([card('a1'), card('a2')])], new Map())?.card?.id).toBe('a2')
    expect(hud.deskHud([job([card('a1', { url: 'engram://computer-control/bot-b1' }), card('a2', { url: 'file:///tmp/x' })])], new Map())).toBeNull()
  })

  it('closes when the card is answered, settled, expired or its job ended', () => {
    for (const closed of [job([card('a1', { answer: 'approve' })]), job([card('a1', { answer: 'decline', ended: 'expired' })]), job([card('a1', { settled: true })]), job([card('a1')], { state: 'stopped' }), job([card('a1')], { state: 'done' })]) {
      expect(hud.deskHud([closed], new Map())).toBeNull()
    }
  })

  it('shows the planner sentence verbatim when a run ended waiting for the person or blocked, and a card wins over it', () => {
    const ended = new Map([['bot-b2', { kind: 'waiting' as const, text: '로그인은 직접 해 주세요.' }]])
    expect(hud.deskHud([], ended)).toEqual({ lane: 'bot-b2', kind: 'waiting', text: '로그인은 직접 해 주세요.' })
    expect(hud.deskHud([job([card('a1')])], ended)?.kind).toBe('confirm')
  })

  it('maps only a waiting or blocked end with a sentence', () => {
    expect(hud.deskEnd({ status: 'needs_person', question: 'Sign in first.' })).toEqual({ kind: 'waiting', text: 'Sign in first.' })
    expect(hud.deskEnd({ status: 'blocked', question: 'The chart has no controls.' })).toEqual({ kind: 'blocked', text: 'The chart has no controls.' })
    for (const status of ['done', 'stopped', 'interrupted', 'out_of_budget'] as const) expect(hud.deskEnd({ status, question: 'x' })).toBeUndefined()
    expect(hud.deskEnd({ status: 'blocked' })).toBeUndefined()
  })

  it('has exactly three kinds, none of them a running step', () => {
    const shared = readFileSync(new URL('../src/shared/desktop.ts', import.meta.url), 'utf8')
    expect(/interface DeskHudDto \{[^}]*kind: ([^;]+);/.exec(shared)?.[1]).toBe(`'confirm' | 'waiting' | 'blocked'`)
  })
})

describe('desk hud from stored state', () => {
  it('follows the stored card: shown when it opens, gone when it is answered in the room or from the hud', async () => {
    hud.watchDeskHud({} as never)
    fake.tasks = [job([card('a1')])]
    tell({ type: 'tasks:changed' })
    await settle()
    expect(fake.shown).toEqual([expect.objectContaining({ kind: 'confirm', card: { task: 't1', id: 'a1', lang: 'ko' } })])
    tell({ type: 'tasks:changed' })
    await settle()
    expect(fake.shown).toHaveLength(1)
    fake.tasks = [job([card('a1', { answer: 'approve' })])]
    tell({ type: 'tasks:changed' })
    await settle()
    expect(fake.shown).toEqual([expect.objectContaining({ kind: 'confirm' }), null])
  })

  it('shows a waiting end until the person writes, and clears it when the turn ends', async () => {
    hud.watchDeskHud({} as never)
    let wrote: () => void = () => undefined
    hud.deskRunEnded('bot-b1', { status: 'needs_person', question: '비밀번호는 직접 넣어 주세요.' }, () => new Promise(resolve => { wrote = resolve }))
    await settle()
    expect(fake.shown).toEqual([{ lane: 'bot-b1', kind: 'waiting', text: '비밀번호는 직접 넣어 주세요.' }])
    wrote()
    await settle()
    expect(fake.shown.at(-1)).toBeNull()
    hud.deskRunEnded('bot-b1', { status: 'blocked', question: '그림만 있어서 못 눌러요.' }, () => new Promise(() => undefined))
    await settle()
    expect(fake.shown.at(-1)).toMatchObject({ kind: 'blocked' })
    tell({ type: 'bot:working', channel: 'bot-b1', working: false })
    await settle()
    expect(fake.shown.at(-1)).toBeNull()
  })

  it('takes the line of a run in the bot\'s own background part away when that bot starts its next turn, and leaves another bot\'s line', async () => {
    hud.watchDeskHud({} as never)
    hud.deskRunEnded('bot-room-1@bot-b1~job-1~p1', { status: 'needs_person', question: '비밀번호를 넣어 주세요.' }, () => new Promise(() => undefined))
    await settle()
    tell({ type: 'bot:working', channel: 'bot-b1', working: true })
    await settle()
    expect(fake.shown.at(-1)).toMatchObject({ kind: 'waiting', text: '비밀번호를 넣어 주세요.' })
    tell({ type: 'bot:working', channel: 'bot-room-1@bot-b1', working: true })
    await settle()
    expect(fake.shown.at(-1)).toBeNull()
  })

  it('shows nothing for a run that ended done, stopped or interrupted', async () => {
    hud.watchDeskHud({} as never)
    for (const status of ['done', 'stopped', 'interrupted'] as const) hud.deskRunEnded('bot-b1', { status }, () => new Promise(() => undefined))
    await settle()
    expect(fake.shown).toEqual([])
  })
})
