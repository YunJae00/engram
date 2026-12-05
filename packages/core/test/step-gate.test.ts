import { describe, expect, it, vi } from 'vitest'
import type { PageMove, WebCourier, WebPage } from '../src/web-types.js'
import { pageTools } from '../src/comet-page-tools.js'

function budgetPortal(answer: (name: string) => PageMove | undefined) {
  let view = 'all', where = 'app'
  const log: string[] = []
  const lists: Record<string, string[]> = { all: ['#1 [button] Mine', '#2 [link] Budget - Kim'], mine: ['#1 [button] All', '#2 [link] Budget - draft', '#3 [button] Approve budget'] }
  const now = (): WebPage => where === 'app' ? { url: 'https://x.test/app', title: 'Docs', text: view, controls: lists[view]! } : { url: `https://x.test/${where}`, title: where, text: `${where} page`, controls: [] }
  const hands: WebCourier = {
    fetchPage: async () => now(),
    readOpen: async () => now(),
    press: async (target): Promise<PageMove> => {
      const name = target.startsWith('#') ? now().controls![Number(target.slice(1)) - 1]!.replace(/^#\d+ \[\w+\] /, '') : target
      const held = answer(name)
      if (held) { log.push(`held ${name}`); return held }
      log.push(`press ${name}`)
      if (name === 'Mine') view = 'mine'
      else if (name === 'All') view = 'all'
      else if (name === 'Budget - draft') where = 'draft'
      return { ok: true, changed: true }
    },
    typeText: async () => ({ ok: true, changed: true }),
    choose: async () => ({ ok: true, changed: true }),
    pressKey: async () => ({ ok: true, changed: true }),
  }
  return { hands, log }
}
const run = (hands: WebCourier, name: string, args: Record<string, unknown>, onCommitted = vi.fn()) => pageTools({}, hands).find(tool => tool.name === name)!.run(args, { task: 'Approve the budget', onCommitted })
const approveHeld = (move: PageMove) => (name: string) => name === 'Approve budget' ? move : undefined
const STEPS = { steps: [{ do: 'press', target: 'Mine' }, { do: 'press', target: '#3' }, { do: 'press', target: '#2' }] }

describe('a press that would commit something asks the person first, on press and on page_steps', () => {
  it('press: a refused commit is reported as not pressed and nothing else is pressed', async () => {
    const { hands, log } = budgetPortal(approveHeld({ ok: false, refused: 'Approve budget' }))
    await run(hands, 'press', { target: 'Mine' })
    const said = await run(hands, 'press', { target: '#3' })
    expect(said).toContain('"Approve budget" was not pressed: it would submit or commit something and the person did not allow it')
    expect(log).toEqual(['press Mine', 'held Approve budget'])
  })

  it('page_steps: the same refusal stops the run and the moves after it are not made', async () => {
    const { hands, log } = budgetPortal(approveHeld({ ok: false, refused: 'Approve budget' }))
    const onCommitted = vi.fn()
    const said = await run(hands, 'page_steps', STEPS, onCommitted)
    expect(said).toContain('Stopped at move 2 of 3')
    expect(said).toContain('the moves after it were not made')
    expect(said).toContain('the person did not allow it')
    expect(log).toEqual(['press Mine', 'held Approve budget'])
    expect(onCommitted).not.toHaveBeenCalled()
  })

  it('page_steps and press: a commit left for the person in the task list is not pressed and the run stops there', async () => {
    for (const name of ['press', 'page_steps'] as const) {
      const { hands, log } = budgetPortal(approveHeld({ ok: false, later: true, refused: 'Approve budget' }))
      if (name === 'press') await run(hands, 'press', { target: 'Mine' })
      const said = await run(hands, name, name === 'press' ? { target: '#3' } : STEPS)
      expect(said, name).toContain('waits for the person\'s approval in their task list')
      expect(log, name).toEqual(['press Mine', 'held Approve budget'])
    }
  })

  it('page_steps and press: a commit the person allowed is counted once and the run goes on', async () => {
    for (const name of ['press', 'page_steps'] as const) {
      const { hands, log } = budgetPortal(approveHeld({ ok: true, changed: true, committed: true }))
      const onCommitted = vi.fn()
      if (name === 'press') await run(hands, 'press', { target: 'Mine' }, onCommitted)
      await run(hands, name, name === 'press' ? { target: '#3' } : STEPS, onCommitted)
      expect(onCommitted, name).toHaveBeenCalledOnce()
      expect(log[1], name).toBe('held Approve budget')
    }
  })
})
