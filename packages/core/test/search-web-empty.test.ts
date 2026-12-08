import { expect, it } from 'vitest'
import { navigationTools } from '../src/bot-navigation-tools.js'
import type { BotToolDeps } from '../src/bot-tools.js'

const search = (fetchPage: () => Promise<unknown>) => navigationTools({ courier: { fetchPage }, guided: false, searchTemplate: async () => 'https://search.example/?q={q}' } as unknown as BotToolDeps)
  .find(tool => tool.name === 'search_web')!.run({ query: '부산 날씨' }, { task: '부산 날씨', steps: [], read: '' } as never)

it('says the search did not run when the results page could not be loaded', async () => {
  const said = await search(async () => { throw new Error('not enough free memory for another browser tab right now (0.9GB free).') })
  expect(said).toContain('did not run')
  expect(said).toContain('not enough free memory')
  expect(said).not.toMatch(/nothing that came back/)
})

it('says an empty results page is empty, not unrelated', async () => {
  const said = await search(async () => ({ url: 'https://search.example/?q=x', title: '', text: '', links: [] }))
  expect(said).toContain('returned an empty page')
  expect(said).not.toMatch(/nothing that came back/)
})

it('searches a default results page until the person\'s own search is learned, and hands back the page\'s own answer', async () => {
  const { defaultSearchTemplate } = await import('../src/search-template.js')
  expect(defaultSearchTemplate('부산 날씨')).toBe('https://search.naver.com/search.naver?query={q}')
  expect(defaultSearchTemplate('Seoul weather')).toBe('https://www.bing.com/search?q={q}')
  const asked: string[] = []
  const prose = `${'부산 날씨 메뉴 '.repeat(60)}현재 온도 14.5° 습도 92% 약한 비`
  const run = (searchTemplate?: () => Promise<string | null>) => navigationTools({ courier: { fetchPage: async (url: string) => { asked.push(url); return { url, title: '부산 날씨', text: prose, links: [{ text: '부산 날씨 예보', url: 'https://weather.example/busan' }] } } }, guided: false, ...(searchTemplate ? { searchTemplate } : {}) } as unknown as BotToolDeps)
    .find(tool => tool.name === 'search_web')!.run({ query: '부산 날씨' }, { task: '부산 날씨', steps: [], read: '' } as never)
  const said = await run(async () => null)
  await run()
  await run(async () => 'https://search.example/?q={q}')
  expect(asked).toEqual([`https://search.naver.com/search.naver?query=${encodeURIComponent('부산 날씨')}`, `https://search.naver.com/search.naver?query=${encodeURIComponent('부산 날씨')}`, `https://search.example/?q=${encodeURIComponent('부산 날씨')}`])
  expect(said).toContain('results for "부산 날씨"')
  expect(said).toContain('현재 온도 14.5°')
  expect(said).not.toMatch(/no search address|Where should I search/)
})

it('searches where the person would: a Korean ask goes to the Korean results page even when the query is written in English', async () => {
  const asked: string[] = []
  const run = (query: string, task: string) => navigationTools({ courier: { fetchPage: async (url: string) => { asked.push(url); return { url, title: '', text: '', links: [] } } }, guided: false } as unknown as BotToolDeps)
    .find(tool => tool.name === 'search_web')!.run({ query }, { task, steps: [], read: '' } as never)
  await run('Lisbon tram fares 2026', '리스본 트램 요금 얼마인지 봐줘')
  await run('Lisbon tram fares 2026', 'How much is a Lisbon tram ride?')
  expect(asked.map(url => new URL(url).host)).toEqual(['search.naver.com', 'www.bing.com'])
})
