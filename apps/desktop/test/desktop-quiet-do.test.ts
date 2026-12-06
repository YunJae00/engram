import { mockedDesk } from './desk-mocks.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuietControlDto, QuietObservationDto } from '../src/shared/desktop.js'

const fake = vi.hoisted(() => ({ view: undefined as QuietObservationDto | undefined, press: vi.fn(), confirmed: vi.fn(), prepare: vi.fn(), scan: vi.fn() }))
vi.mock('electron', () => ({ nativeImage: {} }))
vi.mock('../src/main/work-preview.js', () => ({ showWorkPreview: vi.fn() }))
vi.mock('../src/main/desktop-host.js', () => ({ DesktopHost: { available: () => true } }))
vi.mock('../src/main/desktop-access.js', () => ({ catalogHost: () => ({ request: async () => [] }), bindDesktopForLane: vi.fn(), desktopBinding: () => ({ lane: 'bot-one', source: 'window:7:0', name: 'Messenger', window: '7', pid: 70, readable: true, revision: 0 }), desktopWindows: vi.fn() }))
vi.mock('../src/main/desktop-control.js', () => ({ setDesktopHandoverReset: () => undefined, startDesktopControl: vi.fn(), openDesktopApp: vi.fn(), assertDesktopTurnNotStopped: () => undefined, readControlledDesktop: vi.fn(), actOnDesktop: vi.fn(), desktopControlStatus: () => ({ state: 'idle' }), withDesktopActivity: (_lane: string, run: () => Promise<unknown>) => run() }))
vi.mock('../src/main/desktop-quiet.js', () => ({
  quietVerdict: () => ({ verdict: 'covered', title: 'Messenger' }), quietScan: fake.scan, quietSnapshot: () => fake.view, quietSet: vi.fn(), quietPress: fake.press, quietText: vi.fn(),
  quietControlName: (_snapshot: string, id: string) => fake.view?.controls.find(item => item.id === id)?.name,
}))
vi.mock('../src/main/desktop-quiet-confirm.js', async original => ({ ...await original<typeof import('../src/main/desktop-quiet-confirm.js')>(), prepareQuietConfirmation: fake.prepare, pressQuietConfirmed: fake.confirmed }))
import { desktopAgentTools, irreversibleName } from '../src/main/desktop-agent.js'
const desk = await mockedDesk()

const control = (id: string, name: string, over: Partial<QuietControlDto> = {}): QuietControlDto => ({
  id, type: 'Button', name, value: null, placeholder: null, can: { set: false, press: true, text: false }, enabled: true, offscreen: false, focused: false, secret: false, ...over,
})
const field = (value: string | null) => control('c9', 'Message', { type: 'Edit', value, can: { set: true, press: false, text: true } })
const screen = (controls: QuietControlDto[]): QuietObservationDto => ({
  window: '7', pid: 70, title: 'Messenger', snapshot: 'a'.repeat(32), controls, texts: [], skippedControls: 0, skippedTexts: 0, ms: 50, state: { foreground: false, idleMs: 9000, minimized: false },
})
const press = (control: string, approveAppAction: (...args: unknown[]) => Promise<boolean>, key?: string) => desktopAgentTools('bot-one', desk).find(tool => tool.name === 'app_press')!
  .run({ app: 'Messenger', snapshot: 'a'.repeat(32), control, ...(key ? { key } : {}) }, Object.assign({ task: '팀 채팅방에 회의 시간 알려줘' }, { approveAppAction }))

beforeEach(() => {
  vi.clearAllMocks()
  fake.prepare.mockResolvedValue({ scope: 'scope' })
  fake.confirmed.mockResolvedValue({ pressed: 'invoke', control: 'c5' })
  fake.scan.mockResolvedValue(screen([field('')]))
})

describe('the app tools that stay ask before anything that sends or cannot be taken back', () => {
  it.each(['보내기', 'Send', 'Submit form', 'Delete'])('asks before pressing "%s" and presses nothing when the person says no', async name => {
    fake.view = screen([control('c5', name), field(null)])
    const decline = vi.fn(async () => false)
    expect(JSON.parse(await press('c5', decline))).toMatchObject({ error: 'policy_denied', delivery: 'not_delivered' })
    expect(decline).toHaveBeenCalledOnce()
    expect(fake.press).not.toHaveBeenCalled()
    expect(fake.confirmed).not.toHaveBeenCalled()
  })

  it('asks before any button while a field holds text, whatever the button is named, and not for one that only opens a menu', async () => {
    fake.view = screen([control('c6', '↑'), field('3시에 봬요')])
    const decline = vi.fn(async () => false)
    expect(JSON.parse(await press('c6', decline))).toMatchObject({ error: 'policy_denied' })
    fake.view = screen([control('c6', 'New chat'), field('')])
    fake.press.mockResolvedValue({ pressed: 'invoke', control: 'c6' })
    await press('c6', decline)
    expect(decline).toHaveBeenCalledOnce()
    expect(fake.press).toHaveBeenCalledOnce()
  })

  it('never sends when the window changed after the person said yes', async () => {
    fake.view = screen([control('c5', 'Send'), field('3시에 봬요')])
    fake.confirmed.mockRejectedValueOnce(new Error('This snapshot is stale.'))
    const approve = vi.fn(async () => true)
    expect(JSON.parse(await press('c5', approve))).toMatchObject({ delivery: 'not_delivered', retry: 'unsafe' })
    expect(approve).toHaveBeenCalledOnce()
    expect(fake.press).not.toHaveBeenCalled()
  })

  it('keeps the approval card waiting as long as the person takes, and sends nothing when they decline late', async () => {
    vi.useFakeTimers()
    try {
      fake.view = screen([control('c5', 'Send'), field('3시에 봬요')])
      let finish!: (answer: boolean) => void
      const waiting = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
      const result = press('c9', waiting, 'Enter')
      await vi.advanceTimersByTimeAsync(310_000)
      expect(waiting).toHaveBeenCalledWith('Messenger', 'Send', 'a'.repeat(32), 'scope', { app: 'Messenger', sending: '3시에 봬요' })
      finish(false)
      expect(JSON.parse(await result)).toMatchObject({ error: 'policy_denied' })
      expect(fake.press).not.toHaveBeenCalled()
      expect(fake.confirmed).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('sends through the confirmed control once the person says yes', async () => {
    fake.view = screen([control('c5', 'Send'), field('3시에 봬요')])
    await press('c5', async () => true)
    expect(fake.confirmed).toHaveBeenCalledOnce()
    expect(fake.press).not.toHaveBeenCalled()
  })

  it('names controls that cannot be taken back from the file of the gate that uses them', () => {
    for (const name of ['Submit form', 'Save changes', 'Apply', '저장', '보내기']) expect(irreversibleName(name), name).toBe(true)
    expect(irreversibleName('New chat')).toBe(false)
  })
})
