import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkedSearch, type AgentTool } from '../src/index.js'

const row = (title: string, url: string, words: string): string => `- ${title} — ${url} — ${words}`
const page = (query: string, rows: string[], recent?: number): string => [`results for "${query}" at https://search.example/?q=${encodeURIComponent(query)}:`, ...(recent === undefined ? [] : [recent ? `The first ${recent} are from the last 7 days.` : 'None is from the last 7 days.']), ...rows].join('\n')
const searching = (pages: Record<string, string>): AgentTool & { queries: string[] } => {
  const queries: string[] = []
  return { name: 'search_web', effect: 'read', description: '', argsSchema: {}, queries, run: async args => { queries.push(String(args['query'])); return pages[String(args['query'])] ?? 'that did not work: no results' } }
}
const later = (): number => Date.now() + 60_000

describe('K1 round 2: a teammate\'s search stays the search it had at base', () => {
  it('hands the rows over as the search gave them and passes on the top pages it read, never a results page', async () => {
    const rows = [row('Harbour kayak club spring timetable', 'https://kayak.example/timetable', 'Saturday sessions start at 8'), row('kayak timetable search', 'https://www.google.com/search?q=kayak', 'more results'), row('Tide notes', 'https://tides.example/notes', 'spring tides this week')]
    const search = searching({ 'kayak timetable': page('kayak timetable', rows) }), read: string[] = [], got: string[] = []
    const tool = checkedSearch(search, { ask: () => 'when does the harbour kayak club paddle this spring', due: later, pages: { read: async url => { read.push(url); return `page "${url}"\n\n  Sessions   run 8 to 10.  ` }, got: lines => { got.push(...lines) } } })
    const out = await tool.run({ query: 'kayak timetable' }, { task: '' })
    expect(out).toBe(page('kayak timetable', rows))
    await new Promise(turn => setImmediate(turn))
    expect(read.sort()).toEqual(['https://kayak.example/timetable', 'https://tides.example/notes'])
    expect(got.join('\n')).toContain('The page at https://kayak.example/timetable, opened and read:\npage "https://kayak.example/timetable"\nSessions run 8 to 10.')
    expect(search.queries).toEqual(['kayak timetable'])
    await tool.run({ query: 'kayak timetable' }, { task: '' })
    expect(read).toHaveLength(2)
  })

  it('gives the rows of a search at once while the pages it opens by itself are still loading, and the text of a page that comes later goes on by itself', async () => {
    const rows = [row('Lighthouse opening hours', 'https://beacon.example/hours', 'open daily'), row('Keeper diary', 'https://beacon.example/diary', 'entries from the tower')]
    const search = searching({ 'lighthouse hours': page('lighthouse hours', rows) }), got: string[] = []
    let arrive!: (text: string) => void
    const slow = new Promise<string>(resolve => { arrive = resolve })
    const tool = checkedSearch(search, { ask: () => 'when can the old lighthouse be visited', due: later, pages: { read: url => url.endsWith('/hours') ? slow : new Promise<string>(() => undefined), got: lines => { got.push(...lines) } } })
    const out = await Promise.race([tool.run({ query: 'lighthouse hours' }, { task: '' }), new Promise<string>(resolve => setImmediate(() => resolve('held')))])
    expect(out).toBe(page('lighthouse hours', rows))
    expect(got).toEqual([])
    arrive('page "https://beacon.example/hours"\nThe tower opens at ten.')
    await new Promise(turn => setImmediate(turn))
    expect(got).toEqual(['The page at https://beacon.example/hours, opened and read:', 'page "https://beacon.example/hours"\nThe tower opens at ten.', ''])
  })

  it('looks once more with the last line of the ask when a counted part has too few rows from the asked days, and says the number in hand when time is up, with no model call of its own', async () => {
    const first = [row('Pottery fair opens', 'https://clay.example/fair', 'this weekend'), row('Kiln history', 'https://clay.example/history', 'a look back')]
    const more = [row('Glaze workshop announced', 'https://clay.example/glaze', 'new'), row('Pottery fair opens', 'https://clay.example/fair', 'this weekend')]
    const ask = 'find 2 news items about pottery from this week\nceramics studio announcements'
    const search = searching({ 'pottery news': page('pottery news', first, 1), 'ceramics studio announcements': page('ceramics studio announcements', more, 1) })
    const out = await checkedSearch(search, { ask: () => ask, due: later }).run({ query: 'pottery news' }, { task: '' })
    expect(search.queries).toEqual(['pottery news', 'ceramics studio announcements'])
    expect(out.split('\n').filter(line => line.startsWith('- '))).toEqual([first[0], more[0], first[1]])
    expect(out).not.toContain('there is no time to look further')
    const same = searching({ 'ceramics studio announcements': page('ceramics studio announcements', first, 1) })
    await checkedSearch(same, { ask: () => ask, due: later }).run({ query: 'ceramics studio announcements' }, { task: '' })
    expect(same.queries).toEqual(['ceramics studio announcements'])
    const late = searching({ 'pottery news': page('pottery news', first, 1) })
    const short = await checkedSearch(late, { ask: () => ask, due: () => Date.now() - 60_000 }).run({ query: 'pottery news' }, { task: '' })
    expect(late.queries).toEqual(['pottery news'])
    expect(short).toContain('1 of these rows are from the period asked, for the 2 asked, and there is no time to look further')
    expect(short.split('\n').filter(line => line.startsWith('- '))).toEqual(first)
  })

  it('passes on a search that failed or was stopped exactly as it came back', async () => {
    const search = searching({}), read: string[] = []
    const tool = checkedSearch(search, { ask: () => 'three items about beekeeping', due: later, pages: { read: async url => { read.push(url); return 'x' }, got: () => undefined } })
    expect(await tool.run({ query: 'beekeeping' }, { task: '' })).toBe('that did not work: no results')
    const stop = new AbortController(); stop.abort()
    const stopped = searching({ hives: page('hives', [row('Hive care', 'https://bees.example/care', 'spring')], 0) })
    expect(await checkedSearch(stopped, { ask: () => 'three items about beekeeping', due: later, pages: { read: async url => { read.push(url); return 'x' }, got: () => undefined } }).run({ query: 'hives' }, { task: '', signal: stop.signal })).toBe(page('hives', [row('Hive care', 'https://bees.example/care', 'spring')], 0))
    expect(read).toEqual([])
  })
})

describe('K1 round 3: the item check file is gone and the teammate search keeps its own file', () => {
  it('core has no item-check, lead-check or written-check file, and the wrapper the runner uses comes from teammate-search alone', () => {
    const dir = new URL('../src/', import.meta.url), files = readdirSync(dir).filter(file => file.endsWith('.ts'))
    for (const gone of ['item-check.ts', 'lead-check.ts', 'written-check.ts']) expect(existsSync(new URL(gone, dir)), gone).toBe(false)
    expect(files.filter(file => /\bfunction checkedSearch\b/.test(readFileSync(new URL(file, dir), 'utf8')))).toEqual(['teammate-search.ts'])
    expect(files.filter(file => readFileSync(new URL(file, dir), 'utf8').includes('item-check'))).toEqual([])
    expect(readFileSync(new URL('index.ts', dir), 'utf8')).toContain("export { checkedSearch } from './teammate-search.js'")
    expect(readFileSync(new URL('teammate-search.ts', dir), 'utf8')).not.toMatch(/judge|write\?:|JSON\.parse/)
  })
})
