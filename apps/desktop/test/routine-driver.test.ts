import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/main/agent-browser.js', () => ({
  DEFAULT_LANE: 'main',
  lanePage: () => null,
  agentAbortable: <T>(work: Promise<T>) => work,
  readAgentPage: async () => ({ url: '', title: '', text: '', ...(navigation.wall ? { wall: 'login' } : {}) }),
  agentPage: async () => ({ waitForTimeout: async () => {}, waitForLoadState: async () => {}, waitForFunction: async () => {} }),
}))
const navigation = vi.hoisted(() => ({ commitsAfterMs: 0, wall: false, found: true, acts: [] as string[] }))
vi.mock('../src/main/page-actions.js', () => ({
  pressKey: async () => { navigation.acts.push('key'); return { ok: true } },
  handOn: async () => navigation.found ? {
    hand: {
      click: async ({ timeout }: { timeout: number }) => {
        if (timeout < navigation.commitsAfterMs) throw new Error(`locator.click: Timeout ${timeout}ms exceeded.`)
        navigation.acts.push('click')
      },
      fill: async () => { navigation.acts.push('fill') },
    },
  } : { none: true },
}))
import { describeTarget, routineDriver } from '../src/main/routine-driver.js'

describe('describeTarget', () => {
  it('prefers the human words, falls back to the first selector', () => {
    expect(describeTarget({ text: 'Submit', css: ['#s'] })).toBe('Submit')
    expect(describeTarget({ css: ['#s'] })).toBe('#s')
    expect(describeTarget({})).toBe('the element')
  })
})

describe('routine click', () => {
  it('a found control whose click starts a slow navigation counts as clicked', async () => {
    navigation.commitsAfterMs = 8_000
    expect(await routineDriver().click({ text: 'Archive' })).toEqual({ ok: true })
  })
})

describe('a page that asks for the person', () => {
  it.each([
    ['a press', 'click', () => routineDriver().click({ text: 'Send' })],
    ['a fill', 'fill', () => routineDriver().type({ text: 'Entry' }, 'hello')],
    ['a key', 'key', () => routineDriver().key('Enter')],
  ] as const)('%s that was performed is reported as acted, so nothing runs it again', async (_what, act, run) => {
    Object.assign(navigation, { commitsAfterMs: 0, wall: true, found: true, acts: [] })
    expect(await run()).toEqual({ wall: 'login', acted: true })
    expect(navigation.acts).toEqual([act])
  })

  it('a control that was never found is reported as not acted', async () => {
    Object.assign(navigation, { commitsAfterMs: 0, wall: true, found: false, acts: [] })
    const started = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(started).mockReturnValue(started + 60_000)
    expect(await routineDriver().click({ text: 'Send' })).toEqual({ wall: 'login', acted: false })
    clock.mockRestore()
    expect(navigation.acts).toEqual([])
  })

  it('a press that failed part way is a failure and never a wall to come back to', async () => {
    Object.assign(navigation, { commitsAfterMs: 60_000, wall: true, found: true, acts: [] })
    expect(await routineDriver().click({ text: 'Send' })).toMatchObject({ ok: false })
  })
})
