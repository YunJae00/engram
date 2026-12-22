import { describe, expect, it, vi } from 'vitest'
vi.mock('../src/main/agent-browser.js', () => ({
  DEFAULT_LANE: 'main',
  lanePage: () => null,
  agentAbortable: <T>(work: Promise<T>) => work,
  readAgentPage: async () => ({ url: '', title: '', text: '' }),
  agentPage: async () => ({ waitForTimeout: async () => {}, waitForLoadState: async () => {}, waitForFunction: async () => {} }),
}))
const navigation = vi.hoisted(() => ({ commitsAfterMs: 0 }))
vi.mock('../src/main/page-actions.js', () => ({
  pressKey: vi.fn(),
  handOn: async () => ({
    hand: {
      click: async ({ timeout }: { timeout: number }) => {
        if (timeout < navigation.commitsAfterMs) throw new Error(`locator.click: Timeout ${timeout}ms exceeded.`)
      },
    },
  }),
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
