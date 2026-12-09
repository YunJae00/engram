import { expect, it } from 'vitest'
import { ALREADY_READ, navigationTools } from '../src/bot-navigation-tools.js'
import type { BotToolDeps } from '../src/bot-tools.js'

function desk(pages: Record<string, string>) {
  const fetched: string[] = []
  const courier = { fetchPage: async (url: string) => { fetched.push(url); return { url, title: '안내', text: pages[url] ?? '', links: [] } } }
  const tools = navigationTools({ courier, guided: false, searchTemplate: async () => 'https://find.example/?q={q}' } as unknown as BotToolDeps)
  const call = (name: string, args: Record<string, unknown>) => tools.find(tool => tool.name === name)!.run(args, { task: '수목원 입장료 알려줘' })
  return { fetched, call }
}
const GARDEN = 'https://garden.example/fees', text = `수목원 입장료는 어른 5,000원, 어린이 2,000원이에요. ${'매주 월요일은 쉬어요. '.repeat(30)}`

it('a page opened twice in a row is fetched once, and the second read says it is the same text', async () => {
  const { fetched, call } = desk({ [GARDEN]: text })
  const first = await call('open_page', { url: GARDEN })
  const again = await call('open_page', { url: GARDEN })
  expect(fetched).toEqual([GARDEN])
  expect(first).toContain('어른 5,000원')
  expect(again).toBe(`${ALREADY_READ}\n\n${first}`)
})

it('another part of the page, another word to find, or any other page tool in between reads the page again', async () => {
  const { fetched, call } = desk({ [GARDEN]: text })
  await call('open_page', { url: GARDEN })
  await call('open_page', { url: GARDEN, find: '월요일' })
  await call('open_page', { url: GARDEN, find: '월요일' })
  expect(fetched).toHaveLength(3)
  await call('search_web', { query: '수목원 휴관일' })
  const after = await call('open_page', { url: GARDEN })
  expect(after).not.toContain(ALREADY_READ)
  expect(fetched.filter(url => url === GARDEN)).toHaveLength(4)
})

it('a page that answered with an error, or came back with a part unread, is asked again', async () => {
  const fetched: string[] = []
  const courier = { fetchPage: async (url: string) => { fetched.push(url); return { url, title: '', text: '없는 페이지', links: [], status: 404 } } }
  const open = navigationTools({ courier, guided: false } as unknown as BotToolDeps).find(tool => tool.name === 'open_page')!
  await open.run({ url: GARDEN }, { task: 'x' })
  expect(await open.run({ url: GARDEN }, { task: 'x' })).not.toContain(ALREADY_READ)
  expect(fetched).toHaveLength(2)
  const partial = desk({})
  const half = navigationTools({ courier: { fetchPage: async (url: string) => { partial.fetched.push(url); return { url, title: '안내', text, links: [], faults: ['A frame could not be read.'] } } }, guided: false } as unknown as BotToolDeps).find(tool => tool.name === 'open_page')!
  await half.run({ url: GARDEN }, { task: 'x' })
  expect(await half.run({ url: GARDEN }, { task: 'x' })).not.toContain(ALREADY_READ)
  expect(partial.fetched).toHaveLength(2)
})
