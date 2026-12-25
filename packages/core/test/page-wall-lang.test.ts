import { describe, expect, it, vi } from 'vitest'
import { pageTools, WALL_UNREAD, type SignIn } from '../src/bot-page-tools.js'
import { navigationTools } from '../src/bot-navigation-tools.js'
import { skipWalls } from '../src/team-hire-tools.js'
import type { AgentTool, AgentToolContext } from '../src/agent-loop.js'
import type { WebCourier, WebPage } from '../src/web-types.js'
import type { VaultPaths } from '../src/vault.js'

const walled = (url: string): WebPage => ({ url, title: 'Members only', text: 'Enter your member number and passcode', wall: 'login' })
const behind = (url: string): WebPage => ({ url, title: 'Statement', text: `Statement for March: balance 412,000. ${'row '.repeat(120)}` })

function site() {
  let passed = false
  const courier: WebCourier = {
    fetchPage: async url => passed ? behind(url) : walled(url),
    readOpen: async () => passed ? behind('https://bank.example/statement') : walled('https://bank.example/login'),
    press: async () => ({ ok: true, changed: true }),
  }
  return { courier, pass: () => { passed = true } }
}

const context = (task: string): AgentToolContext => ({ task, signal: new AbortController().signal }) as AgentToolContext
const textOf = (out: unknown): string => typeof out === 'string' ? out : (out as { text: string }).text
const tools = (courier: WebCourier, signIn?: SignIn): AgentTool[] => [
  ...navigationTools({ paths: {} as VaultPaths, retrieve: async () => [], courier, batchReads: true, ...signIn ? { signIn } : {} }),
]
const calls: [string, Record<string, unknown>][] = [
  ['press', { target: 'Statements' }],
  ['open_page', { url: 'https://bank.example/statement' }],
  ['read_open_page', {}],
  ['search_web', { query: 'march statement' }],
  ['read_pages', { pages: [{ url: 'https://bank.example/statement', ready: 'Statement' }] }],
]

describe('a page only the person can get past', () => {
  it.each(calls)('%s raises one card for the wall and, once the person is done, reads the page behind it in the same call', async (name, args) => {
    const { courier, pass } = site()
    const signIn = vi.fn<SignIn>(async () => { pass(); return true })
    const out = textOf(await tools(courier, signIn).find(tool => tool.name === name)!.run(args, context('3월 명세서 잔액 알려줘')))
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(signIn.mock.calls[0]![0]).toMatch(name === 'search_web' ? /^https:\/\// : /^https:\/\/bank\.example\//)
    expect(out).not.toContain(WALL_UNREAD)
    if (name !== 'search_web') expect(out).toContain('412,000')
  })

  it.each(calls)('%s returns one plain fact when the card is declined, expired or stopped, and asks nobody in words', async (name, args) => {
    const { courier } = site()
    const signIn = vi.fn<SignIn>(async () => false)
    const out = textOf(await tools(courier, signIn).find(tool => tool.name === name)!.run(args, context('3월 명세서 잔액 알려줘')))
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(out).toContain(WALL_UNREAD)
    expect(out).not.toMatch(/[가-힣]|ask_person/)
  })

  it.each(calls.filter(([name]) => name !== 'press'))('%s on a reading part of a job raises no card and waits for nobody: the source is not read', async (name, args) => {
    const { courier } = site()
    const signIn = vi.fn<SignIn>(() => new Promise<boolean>(() => undefined))
    const out = textOf(await skipWalls(tools(courier, signIn).find(tool => tool.name === name)!).run(args, context('동네 수영장 자유 수영 시간표 찾아줘')))
    expect(signIn).not.toHaveBeenCalled()
    expect(out).toContain(WALL_UNREAD)
  })

  it('a wall still there after the person hands back raises the next card, never two for one wall', async () => {
    const { courier, pass } = site()
    let answered = 0
    const signIn = vi.fn<SignIn>(async () => { answered += 1; if (answered === 2) pass(); return true })
    const press = pageTools({ signIn }, courier).find(tool => tool.name === 'press')!
    const out = textOf(await press.run({ target: 'Statements' }, context('Read my statement')))
    expect(signIn).toHaveBeenCalledTimes(2)
    expect(out).toContain('412,000')
  })

  it.each([['press', { target: 'Statements' }], ['read_open_page', {}]] as const)('%s loads the open page again when it still shows the wall the person already passed', async (name, args) => {
    const { courier, pass } = site()
    const signIn = vi.fn<SignIn>(async () => false).mockImplementationOnce(async () => { pass(); return true })
    const fetchPage = vi.fn(courier.fetchPage)
    const stale: WebCourier = { ...courier, fetchPage, readOpen: async () => walled('https://bank.example/login') }
    const out = textOf(await tools(stale, signIn).find(tool => tool.name === name)!.run(args, context('Read my statement')))
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(fetchPage).toHaveBeenCalledExactlyOnceWith('https://bank.example/login', expect.anything())
    expect(out).toContain('412,000')
  })

  it.each([
    ['press', { target: 'Send' }],
    ['type_text', { target: 'Entry', text: 'hello', reader: 'app' }],
    ['press_key', { key: 'Enter' }],
  ] as const)('%s that acted before the page asked for the person is performed once across the hand-back', async (name, args) => {
    const { courier, pass } = site()
    const acts: string[] = []
    const act = (what: string) => async () => { acts.push(what); return { ok: true, changed: true } }
    const fetchPage = vi.fn(courier.fetchPage)
    const stale: WebCourier = { ...courier, fetchPage, readOpen: async () => walled('https://bank.example/login'), press: act('press'), typeText: act('type_text'), pressKey: act('press_key') }
    const signIn = vi.fn<SignIn>(async () => false).mockImplementationOnce(async () => { pass(); return true })
    const out = textOf(await pageTools({ signIn }, stale).find(tool => tool.name === name)!.run(args, context('Read my statement')))
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(acts).toEqual([name])
    expect(fetchPage).toHaveBeenCalledExactlyOnceWith('https://bank.example/login', expect.anything())
    expect(out).toContain('412,000')
  })

  it('with no host to ask, the wall is the same fact in any language of the task', async () => {
    const { courier } = site()
    const press = pageTools({}, courier).find(tool => tool.name === 'press')!
    for (const task of ['보고서를 열어줘', 'Open the report'])
      expect(textOf(await press.run({ target: 'Continue' }, context(task)))).toBe(WALL_UNREAD)
  })
})
