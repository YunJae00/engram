import { describe, expect, it, vi } from 'vitest'
import { quietDesktopTools, type QuietCourier } from '../src/desktop-quiet-tools.js'
import { desktopStepArgs, desktopStepSummary, isDesktopTool } from '../src/desktop-tools.js'

const SNAPSHOT = 'a'.repeat(32)
const CONTEXT = { task: 'Ask Claude Desktop about the mail.' }

function setup() {
  const courier: QuietCourier = {
    scan: vi.fn(async () => '{"snapshot":"' + SNAPSHOT + '"}'),
    set: vi.fn(async () => '{"landed":true}'),
    press: vi.fn(async () => '{"pressed":"invoke"}'),
    text: vi.fn(async () => '{"text":"answer"}'),
  }
  const tools = quietDesktopTools(courier)
  const tool = (name: string) => tools.find((one) => one.name === name)!
  return { courier, tools, tool }
}

describe('quiet app tools', () => {
  it('offers no app_do, and app_set keeps its arguments and secrets guarded', async () => {
    const { courier, tools, tool } = setup()
    expect(tools.map(one => one.name)).toEqual(['app_read', 'app_set', 'app_press', 'app_text'])
    expect(quietDesktopTools({ ...courier, do: vi.fn() } as QuietCourier).map(one => one.name)).toEqual(['app_read', 'app_set', 'app_press', 'app_text'])
    await expect(tool('app_set').run({ app: 'Notes', snapshot: SNAPSHOT, control: 'c1', reader: 'app', text: 'token sk-proj-abcdefghijklmnopqrstuvwxyz' }, CONTEXT)).rejects.toThrow(/secret/i)
    expect(courier.set).not.toHaveBeenCalled()
    expect(desktopStepArgs('app_set', { app: 'Notes', text: 'private' })).toEqual({ app: 'Notes', text: '[redacted]' })
  })
  it('are desktop tools with plain step labels and redacted text', () => {
    for (const name of ['app_read', 'app_set', 'app_press', 'app_text']) expect(isDesktopTool(name)).toBe(true)
    expect(desktopStepSummary('app_read', { app: 'Claude' })).toBe('read Claude')
    expect(desktopStepSummary('app_set', { app: 'Claude', text: 'hello' })).toBe('set text in Claude')
    expect(desktopStepSummary('app_press', { app: 'Claude' })).toBe('press in Claude')
    expect(desktopStepSummary('app_text', {})).toBe('read text from the app')
    expect(desktopStepArgs('app_set', { app: 'Claude', snapshot: SNAPSHOT, control: 'c1', text: 'secret-ish', expected: 'old' })).toEqual({ app: 'Claude', snapshot: SNAPSHOT, control: 'c1', text: '[redacted]', expected: '[redacted]' })
  })

  it('reads an app by a title word, with an optional find phrase', async () => {
    const { courier, tool } = setup()
    expect(await tool('app_read').run({ app: ' Claude ' }, CONTEXT)).toContain(SNAPSHOT)
    expect(courier.scan).toHaveBeenCalledWith('Claude', undefined, undefined)
    await tool('app_read').run({ app: 'Claude', find: 'Send' }, CONTEXT)
    expect(courier.scan).toHaveBeenLastCalledWith('Claude', 'Send', undefined)
    expect(await tool('app_read').run({}, CONTEXT)).toContain('takes app')
    expect(await tool('app_read').run({ app: 'Claude', extra: 1 }, CONTEXT)).toContain('takes app')
    expect(courier.scan).toHaveBeenCalledTimes(2)
  })

  it('sets text only with a snapshot and a control from the read, and never a secret', async () => {
    const { courier, tool } = setup()
    expect(await tool('app_set').run({ app: 'Claude', snapshot: SNAPSHOT, control: 'c3', reader: 'app', text: 'Summarize the mail\nfrom today' }, CONTEXT)).toContain('landed')
    expect(courier.set).toHaveBeenCalledWith('Claude', SNAPSHOT, 'c3', 'Summarize the mail\nfrom today', undefined, 'app', CONTEXT)
    await tool('app_set').run({ app: 'Claude', snapshot: SNAPSHOT, control: 'c3', reader: 'app', text: 'new', expected: 'old' }, CONTEXT)
    expect(courier.set).toHaveBeenLastCalledWith('Claude', SNAPSHOT, 'c3', 'new', 'old', 'app', CONTEXT)
    expect(await tool('app_set').run({ app: 'Claude', snapshot: 'short', control: 'c3', reader: 'app', text: 'x' }, CONTEXT)).toContain('needs the snapshot')
    expect(await tool('app_set').run({ app: 'Claude', snapshot: SNAPSHOT, control: 'e3', reader: 'app', text: 'x' }, CONTEXT)).toContain('needs the snapshot')
    await expect(tool('app_set').run({ app: 'Claude', snapshot: SNAPSHOT, control: 'c3', reader: 'app', text: 'token sk-proj-abcdefghijklmnopqrstuvwxyz' }, CONTEXT)).rejects.toThrow(/secret/i)
    expect(courier.set).toHaveBeenCalledTimes(2)
  })

  it('passes a desired final state without turning it into another toggle', async () => {
    const { courier, tool } = setup()
    await tool('app_press').run({ app: 'Fixture', snapshot: SNAPSHOT, control: 'c7', state: 'checked' }, CONTEXT)
    expect(courier.press).toHaveBeenCalledWith('Fixture', SNAPSHOT, 'c7', CONTEXT, { state: 'checked' })
  })

  it('presses a control and leaves deciding what committed to the host', async () => {
    const { courier, tool } = setup()
    const onCommitted = vi.fn()
    expect(await tool('app_press').run({ app: 'Claude', snapshot: SNAPSHOT, control: 'c7' }, { ...CONTEXT, onCommitted })).toContain('invoke')
    expect(courier.press).toHaveBeenCalledWith('Claude', SNAPSHOT, 'c7', expect.objectContaining({ task: CONTEXT.task }))
    expect(onCommitted).not.toHaveBeenCalled()
    expect(await tool('app_press').run({ app: 'Claude', snapshot: SNAPSHOT }, CONTEXT)).toContain('takes app, snapshot and control')
  })

  it('reads text for the window or one control, settling for an answer still being written', async () => {
    const { courier, tool } = setup()
    expect(await tool('app_text').run({ app: 'Claude' }, CONTEXT)).toContain('answer')
    expect(courier.text).toHaveBeenCalledWith('Claude', undefined, undefined, 0, undefined)
    await tool('app_text').run({ app: 'Claude', snapshot: SNAPSHOT, control: 't12', settleSeconds: 8 }, CONTEXT)
    expect(courier.text).toHaveBeenLastCalledWith('Claude', SNAPSHOT, 't12', 8, undefined)
    expect(await tool('app_text').run({ app: 'Claude', control: 't12' }, CONTEXT)).toContain('optional snapshot with control')
    expect(await tool('app_text').run({ app: 'Claude', settleSeconds: 500 }, CONTEXT)).toContain('settleSeconds from 0 to 120')
    expect(courier.text).toHaveBeenCalledTimes(2)
  })
})


it('app_set and app_press say what one background call does and what comes back, with no procedure or other tool\'s name', () => {
  const tools = quietDesktopTools({ scan: vi.fn(), set: vi.fn(), press: vi.fn(), text: vi.fn() })
  for (const name of ['app_set', 'app_press']) {
    const description = tools.find(tool => tool.name === name)!.description
    expect(description).toContain('in the background')
    expect(description).toContain('new snapshot ID')
    expect(description.length).toBeLessThanOrEqual(220)
    expect(description).not.toMatch(/\b(?:app_read|app_text|how:"typed"|foreground)\b/)
  }
})

it('passes only the allowlisted quiet keys and rejects mixed action options', async () => {
  const { tool, courier } = setup()
  const args = { app: 'Notes', snapshot: 'a'.repeat(32), control: 'c1' }
  for (const key of ['Enter', 'Escape', 'Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Control+Enter']) {
    await tool('app_press').run({ ...args, key }, CONTEXT)
    expect(courier.press).toHaveBeenLastCalledWith('Notes', args.snapshot, 'c1', CONTEXT, { key })
  }
  vi.mocked(courier.press).mockClear()
  for (const extra of [{ key: 'Alt+Tab' }, { key: 'Enter', state: 'selected' }, { key: 'Tab', action: 'scroll_down' }]) {
    expect(await tool('app_press').run({ ...args, ...extra }, CONTEXT)).toContain('quiet key')
  }
  expect(courier.press).not.toHaveBeenCalled()
})
