import { mockedDesk } from './desk-mocks.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuietControlDto, QuietObservationDto } from '../src/shared/desktop.js'

const fake = vi.hoisted(() => ({ view: undefined as QuietObservationDto | undefined, press: vi.fn(), confirmed: vi.fn(), prepare: vi.fn(), scan: vi.fn(), set: vi.fn() }))
vi.mock('electron', () => ({ nativeImage: {} }))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn() }))
vi.mock('../src/main/desktop-host.js', () => ({ DesktopHost: { available: () => true } }))
vi.mock('../src/main/desktop-access.js', () => ({ catalogHost: () => ({ request: async () => [] }), bindDesktopForLane: vi.fn(), desktopBinding: () => ({ lane: 'bot-one', source: 'window:7:0', name: 'Messenger', window: '7', pid: 70, readable: true, revision: 0 }), desktopWindows: vi.fn() }))
vi.mock('../src/main/desktop-control.js', () => ({ setDesktopHandoverReset: () => undefined, startDesktopControl: vi.fn(), openDesktopApp: vi.fn(), assertDesktopTurnNotStopped: () => undefined, readControlledDesktop: vi.fn(), actOnDesktop: vi.fn(), desktopControlStatus: () => ({ state: 'idle' }), withDesktopActivity: (_lane: string, run: () => Promise<unknown>) => run() }))
vi.mock('../src/main/desktop-quiet.js', () => ({
  quietVerdict: () => ({ verdict: 'covered', title: 'Messenger' }), quietScan: fake.scan, quietSnapshot: () => fake.view, quietSet: fake.set, quietPress: fake.press, quietText: vi.fn(),
  quietControlName: (_snapshot: string, id: string) => fake.view?.controls.find(item => item.id === id)?.name,
}))
vi.mock('../src/main/desktop-quiet-confirm.js', async original => ({ ...await original<typeof import('../src/main/desktop-quiet-confirm.js')>(), prepareQuietConfirmation: fake.prepare, pressQuietConfirmed: fake.confirmed }))
let { desktopAgentTools } = await import('../src/main/desktop-agent.js')
let desk = await mockedDesk()
let { jobEnded } = await import('core')

const NOTE = '집주인님, 이번 달 관리비는 25일에 보낼게요.'
const SNAP = 'a'.repeat(32)
const control = (id: string, name: string, over: Partial<QuietControlDto> = {}): QuietControlDto => ({
  id, type: 'Button', name, value: null, placeholder: null, can: { set: false, press: true, text: false }, enabled: true, offscreen: false, focused: false, secret: false, ...over,
})
const field = (value: string | null, id = 'c9') => control(id, 'Message', { type: 'Edit', value, can: { set: true, press: false, text: true } })
const screen = (controls: QuietControlDto[], title = 'Messenger'): QuietObservationDto => ({
  window: '7', pid: 70, title, snapshot: SNAP, controls, texts: [], skippedControls: 0, skippedTexts: 0, ms: 50, state: { foreground: false, idleMs: 9000, minimized: false },
})
const tool = (name: string, lane = 'bot-one') => desktopAgentTools(lane, desk).find(one => one.name === name)!
const set = (text: string, reader?: string, app = 'Messenger', lane = 'bot-one', id = 'c9') => tool('app_set', lane).run({ app, snapshot: SNAP, control: id, text, ...(reader ? { reader } : {}) }, { task: '집주인한테 관리비 보낸다고 써줘' })
const press = (id: string, approveAppAction: (...args: unknown[]) => Promise<boolean>, extra: { key?: string; app?: string; lane?: string } = {}) => tool('app_press', extra.lane)
  .run({ app: extra.app ?? 'Messenger', snapshot: SNAP, control: id, ...(extra.key ? { key: extra.key } : {}) }, Object.assign({ task: '집주인한테 관리비 보낸다고 써줘' }, { approveAppAction }))

beforeEach(async () => {
  vi.resetModules()
  ;({ desktopAgentTools } = await import('../src/main/desktop-agent.js')); (desk = await mockedDesk())
  ;({ jobEnded } = await import('core'))
  vi.clearAllMocks()
  fake.prepare.mockResolvedValue({ scope: 'scope' })
  fake.confirmed.mockResolvedValue({ pressed: 'invoke', control: 'c5' })
  fake.press.mockResolvedValue({ pressed: 'invoke', control: 'c6' })
  fake.set.mockResolvedValue({ landed: true, exact: true, value: '', ms: 5, control: 'c9', foregroundChanged: false })
  fake.scan.mockResolvedValue(screen([field(NOTE)]))
  fake.view = screen([control('c5', 'Send'), control('c6', '↑'), field(NOTE)])
})

describe('words typed in an app for another person are left written for them to send', () => {
  it('a typing call without reader is refused and nothing reaches the app', async () => {
    expect(await set(NOTE)).toContain('reader')
    expect(fake.set).not.toHaveBeenCalled()
  })

  it('a note to a landlord, then Enter, the button beside the field and a plainly named send button: nothing is pressed, no card is asked, and the result says it is left for the person', async () => {
    await set(NOTE, 'people')
    const ask = vi.fn(async () => true)
    for (const [id, key] of [['c9', 'Enter'], ['c6', undefined], ['c5', undefined]] as const) {
      expect(JSON.parse(await press(id, ask, key ? { key } : {}))).toEqual({ left_for_person: true, pressed: false, delivery: 'not_delivered' })
    }
    expect(ask).not.toHaveBeenCalled()
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(fake.confirmed).not.toHaveBeenCalled()
    expect(fake.press).not.toHaveBeenCalled()
  })

  it('a parts search typed for the program takes today\'s card with today\'s words: approve presses, decline does not', async () => {
    fake.view = screen([control('c5', 'Search'), field('M8 볼트')], 'Inventory')
    await set('M8 볼트', 'app', 'Inventory')
    const decline = vi.fn(async () => false)
    expect(JSON.parse(await press('c9', decline, { key: 'Enter', app: 'Inventory' }))).toMatchObject({ error: 'policy_denied', delivery: 'not_delivered' })
    expect(decline).toHaveBeenCalledWith('Inventory', 'Send', SNAP, 'scope', { app: 'Messenger', sending: 'M8 볼트' })
    expect(fake.confirmed).not.toHaveBeenCalled()
    const approve = vi.fn(async () => true)
    await press('c9', approve, { key: 'Enter', app: 'Inventory' })
    expect(fake.confirmed).toHaveBeenCalledOnce()
  })

  it('people text in one window or lane does not hold another window\'s or another lane\'s presses', async () => {
    await set(NOTE, 'people')
    const ask = vi.fn(async () => false)
    await press('c5', ask, { lane: 'bot-two' })
    await press('c5', ask, { app: 'Inventory' })
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('the hold ends only when the same field is set for the program or the job ends; a read without the words, a look at one control, typing in another field or another window keeps it', async () => {
    const ask = vi.fn(async () => false)
    await set(NOTE, 'people')
    await set('관리비', 'app', 'Messenger', 'bot-one', 'c4')
    fake.scan.mockResolvedValueOnce(screen([control('c5', 'Send')]))
    await tool('app_read').run({ app: 'Messenger', find: 'Send' }, { task: '' })
    fake.scan.mockResolvedValueOnce(screen([field('')]))
    await tool('app_read').run({ app: 'Messenger' }, { task: '' })
    await set('M8 볼트', 'app', 'Inventory', 'bot-one', 'c9')
    expect(JSON.parse(await press('c5', ask))).toMatchObject({ left_for_person: true })
    expect(ask).not.toHaveBeenCalled()
    await set('관리비 25일', 'app')
    await press('c5', ask)
    expect(ask).toHaveBeenCalledTimes(1)
    await set(NOTE, 'people')
    jobEnded('bot-one')
    await press('c5', ask)
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('a set the app rejected neither holds a draft nor clears one, and an inexact set for the program clears nothing', async () => {
    const ask = vi.fn(async () => false)
    fake.set.mockResolvedValueOnce({ landed: false, exact: false, value: '', ms: 5, control: 'c9', foregroundChanged: false })
    await set(NOTE, 'people')
    await press('c5', ask)
    expect(ask).toHaveBeenCalledTimes(1)
    await set(NOTE, 'people')
    fake.set.mockResolvedValueOnce({ landed: false, exact: false, value: NOTE, ms: 5, control: 'c9', foregroundChanged: false })
    await set('', 'app')
    fake.set.mockResolvedValueOnce({ landed: true, exact: false, value: NOTE, ms: 5, control: 'c9', foregroundChanged: false })
    await set('', 'app')
    expect(JSON.parse(await press('c5', ask))).toMatchObject({ left_for_person: true })
    expect(ask).toHaveBeenCalledTimes(1)
  })
})
