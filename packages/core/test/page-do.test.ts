import { describe, expect, it, vi } from 'vitest'
import type { PageMove, WebCourier, WebPage } from '../src/web-types.js'
import { pageTools } from '../src/bot-page-tools.js'
import { runToolSession } from '../src/agent-session.js'
import { navigationTools } from '../src/bot-navigation-tools.js'
import type { Engine, EngineCwd, ToolSessionJob } from '../src/engine/types.js'

const page = (controls: string[], text = 'Orders', url = 'https://shop.test/orders'): WebPage => ({ url, title: 'Orders', text, controls })
function courier(pages: WebPage[]) {
  let at = 0
  const next = (): PageMove => { at = Math.min(at + 1, pages.length - 1); return { ok: true, changed: true } }
  return {
    fetchPage: vi.fn(),
    readOpen: vi.fn(async () => pages[at]!),
    press: vi.fn(async (): Promise<PageMove> => next()),
    typeText: vi.fn(async (): Promise<PageMove> => next()),
    choose: vi.fn(async (): Promise<PageMove> => next()),
    pressKey: vi.fn(async (): Promise<PageMove> => next()),
    scroll: vi.fn(async (): Promise<PageMove> => next()),
  } satisfies WebCourier
}
const tool = (hands: WebCourier, name: string) => pageTools({}, hands).find(one => one.name === name)!
const context = { task: 'Filter the orders' }

describe('the lead makes each page move itself, with no second model picking controls', () => {
  it('reaches a filter goal through page_steps in one call of a scripted lead, and calls no model inside the tool', async () => {
    const hands = courier([page(['#1 [button] Filters']), page(['#1 [button] Filters (open)', '#2 [input:text] From', '#3 [select] Status']), page(['#2 [input:text] From'], 'Orders from 2026, shipped')])
    const calls: string[] = []
    const engine = {
      runTools: async (job: ToolSessionJob) => {
        calls.push('lead')
        const steps = job.tools.find(one => one.name === 'page_steps')!
        const said = await steps.run({ steps: [{ do: 'press', target: '#1' }, { do: 'type', reader: 'app', target: '#2', text: '2026' }, { do: 'choose', target: '#3', option: 'Shipped' }] })
        return { answer: String(said).includes('Orders from 2026, shipped') ? '2026년 배송 완료 주문만 보이게 걸러 놨어요.' : '못 했어요.' }
      },
      quick: async () => { calls.push('quick'); return { text: '' } },
    } as unknown as Engine
    const result = await runToolSession({ engine, workdir: 'tmp' as EngineCwd, tools: pageTools({}, hands) }, '올해 배송 끝난 주문만 보여줘')
    expect(result.answer).toBe('2026년 배송 완료 주문만 보이게 걸러 놨어요.')
    expect(calls).toEqual(['lead'])
    expect(hands.press).toHaveBeenCalledWith('#1', expect.anything())
    expect(hands.typeText).toHaveBeenCalledWith('#2', '2026', false, expect.anything(), 'app')
    expect(hands.choose).toHaveBeenCalledWith('#3', 'Shipped', expect.anything())
  })

  it('no menu holds page_do, with or without a decision function in the dependencies', () => {
    const names = (extra: object) => navigationTools({ paths: {} as never, retrieve: async () => [], courier: courier([page([])]), ...extra } as never).map(one => one.name)
    expect(names({ decidePage: async () => ({ choice: 'done', confidence: 1, ms: 1 }) })).toEqual(names({}))
    expect(names({})).not.toContain('page_do')
    expect(names({})).toEqual(expect.arrayContaining(['page_steps', 'press', 'type_text', 'choose']))
  })

  it('keeps host commit evidence from a press whose label did not reveal it', async () => {
    const hands = courier([page(['#1 [button] Continue'])])
    hands.press.mockResolvedValueOnce({ ok: true, changed: true, committed: true })
    const onCommitted = vi.fn()
    await tool(hands, 'press').run({ target: '#1' }, { ...context, onCommitted })
    expect(onCommitted).toHaveBeenCalledOnce()
  })

  it('goes on after a control that would not take the move, with the error returned to the lead', async () => {
    const hands = courier([page(['#1 [button] Career', '#2 [button] Filters']), page(['#3 [button] Entry level'], 'Filters open')])
    hands.press.mockResolvedValueOnce({ ok: false, error: 'locator.click: Timeout 3000ms exceeded.' })
    expect(await tool(hands, 'press').run({ target: '#1' }, context)).toContain('that did not work: locator.click: Timeout 3000ms exceeded.')
    expect(await tool(hands, 'press').run({ target: '#2' }, context)).toContain('Filters open')
  })

  it('says when a press changed nothing, so the lead picks another control', async () => {
    const hands = courier([page(['#1 [button] More'])])
    hands.press.mockResolvedValueOnce({ ok: true, changed: false })
    expect(await tool(hands, 'press').run({ target: '#1' }, context)).toContain('nothing on the page changed')
  })
})
