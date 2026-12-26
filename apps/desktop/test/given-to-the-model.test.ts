import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { botTools, continuationPrompt, handBackTool, jobBoard, jobFacts, keepSources, KEPT_UNSAID, landedLine, RESULT_TABLE, sourceLink, resultFacts, searchChatsTool, teamContext, wordsBack, type AgentTool, type DelegatedTask, type HandBack, type TeamMember, type VaultPaths } from 'core'
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))
import { learningTools } from '../src/main/learning-wiring.js'
import { deskActivityTool, notificationsTool } from '../src/main/host-tools.js'

const AT = '2026-12-20T03:00:00.000Z'
const part = (id: string, state: TeamMember['state'], more: Partial<TeamMember> = {}): TeamMember => ({ id, parentId: null, depth: 1, role: `mate ${id}`, title: `tide ${id}`, brief: `tide table ${id}`, botId: `bot-${id}`, peer: { inbox: '' }, lookup: true, background: true, state, sessionKey: `team-t-${id}`, hiredAt: AT, ...more })
const job = (members: TeamMember[]): DelegatedTask => ({ id: 't-9', goal: 'Tide tables for the harbours', botId: 'lead', state: 'waiting', turns: 1, createdAt: AT, updatedAt: AT, approvals: [], log: [], team: { members, ask: 'Tide tables for the harbours, one each', hires: members.length, maxHires: 6, maxDepth: 2, big: false } })
const pagesDown = (id: string): TeamMember => part(id, 'failed', { ended: 'error', cause: 'page-tool', failing: 'the reading browser did not start' })
const LINK = /^\[[^\]\n]+\]\((https?:\/\/\S+)\)$/
const linksIn = (text: string): string[] => text.match(/\[[^\][\n]+\]\(https?:\/\/[^\s)]+\)/g) ?? []

async function vault(): Promise<VaultPaths> {
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/given-to-the-model-'))
  const paths = { root, workspace: root, cache: join(root, '.engram'), notes: join(root, 'notes') } as unknown as VaultPaths
  await mkdir(paths.notes, { recursive: true })
  return paths
}

describe('a job whose parts all ended the same way is one fact, not a table', () => {
  it.each([2, 5])('%i parts that could open no page: no row, no table sentence, the cause in plain words and the retry fact', count => {
    const task = job(Array.from({ length: count }, (_, at) => pagesDown(`p${at}`))), input = continuationPrompt(task, 'report')
    expect(input.split('\n').filter(line => line.startsWith('- '))).toEqual([])
    expect(input).not.toContain('Results:')
    expect(input).not.toContain(RESULT_TABLE)
    expect(input).not.toMatch(/\btable, a row\b|gets a row/)
    expect(input).toContain('Every part ended the same way: web pages could not be opened: ')
    for (const m of task.team!.members) expect(input).toContain(`${m.role} (${m.title})`)
    expect(input).toContain("Above this message, beside each name, is a button that tries it again; the person can press it.")
    expect(input).not.toMatch(/\btool\b/)
    expect(input).not.toContain('the reading browser did not start')
    expect(resultFacts(task)).toBe(input.split('\n').find(line => line.startsWith('No part is running')))
  })

  it('with one part that found something every part has its row, and the table sentence is there', () => {
    const task = job([pagesDown('a'), pagesDown('b'), part('c', 'done', { result: 'High water 06:40', handBack: { items: [{ text: 'High water 06:40', sources: ['[Harbour board](https://tides.example/c)'] }], status: 'done' } })])
    const input = continuationPrompt(task, 'report')
    expect(input.split('\n').filter(line => line.startsWith('- '))).toHaveLength(3)
    expect(input.split('\n')[0]).toContain(RESULT_TABLE)
    expect(input).toContain('a part that ended without a result gets a row saying so plainly')
    expect(input).not.toContain('ended the same way')
    expect(input).toContain("Above this message, beside mate a (tide a); mate b (tide b), is a button that tries it again")
  })

  it('parts still open, a single part and parts already sent again are not that one fact', () => {
    expect(continuationPrompt(job([pagesDown('a'), pagesDown('b'), part('c', 'working')]), 'report')).toContain('Results:')
    expect(continuationPrompt(job([pagesDown('a')]), 'report')).toContain('Results:')
    const tried = job([pagesDown('a'), pagesDown('b')].map(m => ({ ...m, attempts: [{ by: m.role, ended: 'error' as const }] })))
    expect(continuationPrompt(tried, 'report')).toContain('Every part ended the same way')
    expect(continuationPrompt(tried, 'report')).not.toContain('tries it again')
  })
})

describe('a source is a ready link wherever the model reads it', () => {
  const titles = new Map([['https://tides.example/busan', 'Busan tide table [2026]'], ['https://tides.example/long', 'Very long harbour notice '.repeat(6)]])
  const sources = ['https://tides.example/busan', 'https://tides.example/long', 'https://untitled.example/path?day=3', '[Old title](https://tides.example/busan)', 'harbour memo']
  const handed = async (): Promise<HandBack> => {
    let kept: HandBack | undefined
    const tool = handBackTool({ brief: 'tide table of the south harbour' }, () => 0, back => { kept = back }, new Set(['harbour memo']), () => false, titles)
    expect(JSON.parse(await tool.run({ items: sources.map(source => ({ text: 'High water 06:40', sources: [source] })), status: 'done' }, { task: '' }))).toMatchObject({ accepted: true })
    return kept!
  }

  it('a hand-back keeps each address unchanged with the title its tools returned, and each reads as a link; a name stays a name', async () => {
    const kept = await handed(), addresses = [sources[0], sources[1], sources[2], sources[0]]
    expect(kept.items.map(item => item.sources[0])).toEqual([...addresses, 'harbour memo'])
    expect(kept.items.map(item => item.titles)).toEqual([{ [sources[0]!]: titles.get(sources[0]!) }, { [sources[1]!]: titles.get(sources[1]!) }, undefined, { [sources[0]!]: titles.get(sources[0]!) }, undefined])
    const got = kept.items.map(item => sourceLink(item.sources[0]!, item.titles))
    expect(got[0]).toBe('[Busan tide table 2026](https://tides.example/busan)')
    expect(got[2]).toBe('[untitled.example](https://untitled.example/path?day=3)')
    expect(got[3]).toBe(got[0])
    expect(got[4]).toBe('harbour memo')
    for (const [at, source] of got.slice(0, 4).entries()) expect(LINK.exec(source)?.[1]).toBe(addresses[at])
    expect(Array.from(/^\[(.*)\]\(/.exec(got[1]!)![1]!).length).toBeLessThanOrEqual(60)
    const words = wordsBack('High water 06:40', [sources[0]!], titles)!.items[0]!
    expect(sourceLink(words.sources[0]!, words.titles)).toBe(got[0])
  })

  it('the titles come from the rows and pages the part itself read', async () => {
    const seen = new Set<string>(), read = new Map<string, string>()
    const search: AgentTool = { name: 'search_web', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => 'results for "tide" at https://find.example/?q=tide:\n- Mokpo tide times — https://tides.example/mokpo — high water twice a day — 2026-12-19\n' }
    const open: AgentTool = { name: 'open_page', effect: 'read', acts: false, description: '', argsSchema: {}, run: async () => 'page "Yeosu harbour notice" at https://tides.example/yeosu:\nHigh water 05:10' }
    await keepSources(search, seen, read).run({ query: 'tide' }, { task: '' })
    await keepSources(open, seen, read).run({ url: 'https://tides.example/yeosu' }, { task: '' })
    expect(Object.fromEntries(read)).toEqual({ 'https://tides.example/mokpo': 'Mokpo tide times', 'https://tides.example/yeosu': 'Yeosu harbour notice' })
  })

  it('the board, a landed line, the live jobs and the result input give every source as a link, also one kept with no title, and a repeated source by its number', () => {
    const titledPart = part('a', 'done', { result: 'High water 06:40', handBack: { items: [{ text: 'High water 06:40', sources: ['https://tides.example/a', 'harbour memo'], titles: { 'https://tides.example/a': 'Port office' } }, { text: 'Low water 12:50', sources: ['https://tides.example/a'], titles: { 'https://tides.example/a': 'Port office' } }], status: 'done' } })
    const bare = part('b', 'done', { result: 'Low water 12:05', handBack: { items: [{ text: 'Low water 12:05', sources: ['https://tides.example/b?x=1'] }], status: 'done' } })
    const words = part('c', 'done', { result: 'Slack water near noon', sources: ['https://tides.example/c'] })
    const task = job([titledPart, bare, words, part('d', 'working')])
    const want = ['[Port office](https://tides.example/a)', '[tides.example](https://tides.example/b?x=1)']
    const input = continuationPrompt(task, 'report')
    for (const text of [jobBoard(task, 'd'), `${landedLine(task, titledPart)}\n${landedLine(task, bare)}`, jobFacts([task], 'lead', new Date(AT)), input]) {
      expect(linksIn(text)).toEqual(expect.arrayContaining(want))
      expect(text).toContain('harbour memo')
      expect(text.replace(/\]\(https?:\/\/[^\s)]+\)/g, ']')).not.toMatch(/https?:\/\//)
    }
    expect(linksIn(input)).toEqual([want[0], want[1], '[tides.example](https://tides.example/c)'])
    expect(input).toContain('Low water 12:50[1]')
  })
})

describe('nothing empty is stated', () => {
  it('an idle bot with no team and no job gets no team block and no job block', async () => {
    const paths = await vault()
    expect(await teamContext(paths, 'solo', [], true)).toBe('')
    expect(jobFacts([], 'solo')).toBe('')
    expect(jobFacts([job([part('a', 'working')])], 'another-room')).toBe('')
  })

  it('a reading tool that found nothing returns one plain fact and no instruction', async () => {
    const paths = await vault()
    const empty: Record<string, () => Promise<string>> = {
      search_memory: () => botTools({ paths, retrieve: async () => [] }).find(tool => tool.name === 'search_memory')!.run({ query: 'kiln firing schedule' }, { task: '' }),
      search_chats: () => searchChatsTool({ chats: async () => [] }).run({ query: 'kiln firing schedule' }, { task: '' }),
      desk_activity: () => deskActivityTool(async () => null).run({ days: 2 }, { task: '' }),
      notifications: () => notificationsTool(async () => []).run({ days: 2 }, { task: '' }),
    }
    for (const [name, run] of Object.entries(empty)) {
      const out = await run()
      expect(out, name).toMatch(/^no /i)
      expect(out.split(/[.;:—] /), name).toHaveLength(1)
      expect(out, name).not.toMatch(/\b(say|tell|try|guess|answer|call|vault|notebook|memory|store)\b/i)
    }
  })
})

describe('keep_in_mind returns what is kept now', () => {
  const keeper = (paths: VaultPaths) => learningTools(paths, 'bot-kiln', () => '').find(tool => tool.name === 'keep_in_mind')!
  it('a second fact of a kind returns both lines, a correction with replaces returns one', async () => {
    const paths = await vault(), tool = keeper(paths)
    expect(JSON.parse(await tool.run({ kind: 'profile', facts: ['The studio closes on Thursdays'] }, { task: '' }))).toEqual({ kept: ['The studio closes on Thursdays'], unsaid: KEPT_UNSAID })
    await tool.run({ kind: 'how', facts: ['Glaze orders go out by courier'] }, { task: '' })
    expect(JSON.parse(await tool.run({ kind: 'profile', facts: ['The kiln holds forty cups'] }, { task: '' })).kept).toEqual(['The studio closes on Thursdays', 'The kiln holds forty cups'])
    const fixed = JSON.parse(await tool.run({ kind: 'profile', facts: ['The studio closes on Mondays'], replaces: ['The studio closes on Thursdays'] }, { task: '' }))
    expect(fixed.kept).toEqual(['The kiln holds forty cups', 'The studio closes on Mondays'])
    expect(JSON.parse(await tool.run({ kind: 'profile', replaces: ['The kiln holds forty cups'] }, { task: '' })).kept).toEqual(['The studio closes on Mondays'])
  })
})
