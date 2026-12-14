import { describe, expect, it } from 'vitest'
import { runToolSession } from '../src/agent-session.js'
import { sessionShape } from '../src/agent-session-shape.js'
import { judged, JUDGED, sessionRules } from './rules.js'
import { promptParts, SPEAK_RULE, type SessionFlags } from '../src/prompt.js'
import { LOOKUP_TOOLS } from '../src/team-hire-tools.js'
import type { Engine, EngineCwd, NativeTools, ToolSessionJob } from '../src/engine/types.js'
import { pageTools } from '../src/bot-page-tools.js'
import type { WebPage } from '../src/web-types.js'

const native = { cwd: '/vault/workspace/tasks/bot-1', mode: 'auto', workspace: '/vault/workspace' } as NativeTools
const base = { desktop: false, native }
const NOTE_MENU = ['keep_in_mind', 'search_memory', 'read_note', 'search_chats', 'file_read', 'find_files', 'ask_person', 'report_result_check']
const LANE_MENU = ['assign', 'steer', 'stop', 'team_status', 'search_web', 'read_pages', 'open_page', 'read_open_page', 'search_memory', 'read_note', 'search_chats', 'ask_person']
const DECK_MENU = ['ppt_build', 'word_write', 'file_read', 'file_read_package', 'file_edit_package', 'file_read_workbook', 'file_create_workbook', 'file_create_copy', 'find_files', 'render_file', 'search_web', 'read_pages', 'search_memory', 'read_note', 'report_result_check']
const count = (text: string, rule: string): number => text.split(rule).length - 1
const DESK = 'work in the apps on this computer, in the background while they keep using it'
const WORK_ONLY = ['short script', 'Commands are not sandboxed']
const replies = /replies|button/i
const TEAMMATES = 'hand work to teammates'

describe('c13c: a session is sent the rules for its tools and its turn kind', () => {
  const teammate = sessionRules({ ...base, kind: 'lookup', tools: [...LOOKUP_TOOLS] })
  const lone = sessionRules({ ...base, native: undefined, kind: 'lookup', tools: LANE_MENU })
  const note = sessionRules({ ...base, kind: 'work', tools: NOTE_MENU })
  const deck = sessionRules({ ...base, kind: 'work', tools: DECK_MENU })

  it('a lookup gets no receipt, file, Office, desktop or work-reply rule', () => {
    for (const rules of [teammate, lone]) {
      for (const rule of [...WORK_ONLY]) expect(count(rules, rule)).toBe(0)
      expect(rules).not.toMatch(replies)
      expect(count(rules, SPEAK_RULE)).toBe(1)
    }
    expect(count(teammate, TEAMMATES)).toBe(0)
    expect(count(lone, TEAMMATES)).toBe(1)
    for (const rules of [teammate, lone]) expect(rules).not.toMatch(/hire_members|review_member|never hire|review with/)
  })

  it('work keeps exactly one reply-shape rule and the choice rule, and Office rules only with Office tools', () => {
    for (const rules of [note, deck]) {
      expect(count(rules, SPEAK_RULE)).toBe(1)
      expect(rules).not.toMatch(replies)
      expect(judged(SPEAK_RULE, rules)).toEqual(JUDGED)
      expect(rules).not.toContain('Before the final answer after browser work')
    }
    expect(note).not.toMatch(/Word, Excel, PowerPoint/)
    expect(deck).toContain(promptParts({ ...base, kind: 'work', tools: DECK_MENU }).canDo)
  })

  it('fits a char budget per kind (before c13c: lookup teammate 28.7k, lone lookup 25.9k, desk note 30.0k)', () => {
    expect(teammate.length).toBeLessThan(3_300)
    expect(lone.length).toBeLessThan(3_300)
    expect(note.length).toBeLessThan(3_800)
  })

  it('with no tool list or kind it is the full work set, so a session warmed ahead matches a default bot', () => {
    const full = sessionRules({ ...base })
    for (const rule of [SPEAK_RULE, TEAMMATES, 'short script', 'Word, Excel, PowerPoint']) expect(count(full, rule)).toBe(1)
    expect(full).toMatch(/search the web/)
  })
})

describe('c13c: the turn kind reaches the session from its options', () => {
  const run = async (options: Parameters<typeof runToolSession>[2], names = NOTE_MENU): Promise<ToolSessionJob> => {
    const jobs: ToolSessionJob[] = []
    const engine = { id: 'claude', desktopToolIsolation: true, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '休暇' } } } as unknown as Engine
    const tools = names.map(name => ({ name, effect: 'read' as const, description: name, argsSchema: {}, run: async () => '' }))
    await runToolSession({ engine, workdir: '/tmp' as EngineCwd, tools }, '‘내일 휴가입니다’를 일본어 한 줄로', options)
    return jobs[0]!
  }
  it('a lookup has none of them either; a plain turn has each once', async () => {
    const lookup = await run({ lookup: true }, LANE_MENU)
    for (const rule of ['short script', 'Commands are not sandboxed']) expect(count(`${lookup.system}\n${lookup.prompt}`, rule)).toBe(0)
    const work = await run({})
    expect(count(work.system, SPEAK_RULE)).toBe(1)
    expect(work.system).toContain(promptParts({ ...base, native: undefined, kind: 'work', tools: work.tools.map(tool => tool.name) }).canDo)
    expect(`${work.system}\n${work.prompt}`).not.toMatch(replies)
    expect(count(work.prompt, 'replies they did not pick')).toBe(0)
  })
  it('the warmed shape and a default work session render the same rules for the same tools', async () => {
    const work = await run({}, DECK_MENU)
    const engine = { id: 'claude' } as Engine
    const shape = sessionShape({ engine, tools: DECK_MENU.map(name => ({ name, effect: 'read', description: name, argsSchema: {}, run: async () => '' })) })
    expect(shape.system).toBe(work.system)
  })
})

describe('c13c r2: rules follow the turn kind, not just the tools offered', () => {
  const fileTools = ['file_read', 'find_files', 'file_create_copy', 'file_move', 'file_create_workbook', 'file_edit_package', 'open_page', 'read_open_page']
  it('a lookup with every file tool gets no make, hand-in, move, command or Office rule, only where a named file is', () => {
    const work = sessionRules({ ...base, kind: 'work', tools: fileTools })
    const make = (text: string): boolean => /file_create_copy|file_move|Commands are not|short script/.test(text)
    expect(make(work)).toBe(true)
    for (const kind of ['lookup'] as const) {
      const rules = sessionRules({ ...base, kind, tools: fileTools })
      expect(make(rules)).toBe(false)
      for (const rule of ['short script', 'Commands are not sandboxed']) expect(count(rules, rule)).toBe(0)
      expect(rules).toContain(`workspace folder is ${native.workspace}`)
    }
  })

  it('a lookup is sent whole pages, so it never sees a delta it has no rule for; a work turn still gets deltas', async () => {
    const page = (revision: number): WebPage => ({ url: 'https://example.com/', title: '시간표', text: Array.from({ length: 24 }, (_, n) => `${n}번 줄 ${n === 9 ? `값 ${revision}` : ''} ${'변하지 않는 내용. '.repeat(3)}`).join('\n'), controls: ['#1 [button] 다음'], observation: { page: 'one', document: 1, revision } })
    const reads = async (options: Parameters<typeof runToolSession>[2]): Promise<string[]> => {
      let revision = 0
      const tools = pageTools({}, { fetchPage: async () => page(0), readOpen: async () => page(++revision), scroll: async () => ({ ok: true, changed: true }) })
      tools.push({ name: 'open_page', effect: 'read', description: '', argsSchema: {}, run: async () => 'unused' })
      const sent: string[] = []
      const engine = { id: 'mock', runTools: async (job: ToolSessionJob) => {
        const scroll = job.tools.find(tool => tool.name === 'scroll')!
        for (let i = 0; i < 3; i++) sent.push(String(await scroll.run({ to: 'down' })))
        return { answer: '찾았어요' }
      } } as Engine
      await runToolSession({ engine, tools, workdir: '.' as EngineCwd }, '이 페이지 시간표 끝까지 읽어줘', options)
      return sent
    }
    expect((await reads({})).some(text => text.includes('delta from'))).toBe(true)
    expect((await reads({ lookup: true })).some(text => text.includes('delta from'))).toBe(false)
  })
})

describe('c13c r3: a lookup gets no act rule, whatever flags and tools it has', () => {
  const every = ['file_read', 'find_files', 'file_create_copy', 'file_move', 'file_create_workbook', 'file_edit_package', 'file_read_package', 'word_write', 'ppt_build', 'excel_write', 'open_page', 'read_open_page', 'read_pages', 'page_steps', 'search_web', 'desktop_sequence']
  it('all flags on equals all flags off, and holds no Office, receipt, desktop or download rule', () => {
    for (const kind of ['lookup'] as const) {
      const on = sessionRules({ ...base, desktop: true, kind, tools: every })
      const off = sessionRules({ ...base, kind, tools: every })
      expect(on).toBe(off)
      expect(count(on, promptParts({ ...base, kind, tools: every }).gates)).toBe(1)
    }
    const work = sessionRules({ ...base, desktop: true, kind: 'work', tools: every })
    expect(work).toBe(sessionRules({ ...base, kind: 'work', tools: every }))
  })
  it('a lookup offered a page tool is opened without the receipt tool or rule', async () => {
    const jobs: ToolSessionJob[] = []
    const engine = { id: 'claude', desktopToolIsolation: true, runTools: async (job: ToolSessionJob) => { jobs.push(job); return { answer: '네' } } } as unknown as Engine
    const tools = ['open_page', 'read_open_page', 'file_read'].map(name => ({ name, effect: 'read' as const, description: name, argsSchema: {}, run: async () => '' }))
    await runToolSession({ engine, workdir: '/tmp' as EngineCwd, tools }, '이 링크 제목만 말해줘', { lookup: true })
    expect(jobs[0]!.system).not.toContain('Before the final answer after browser work')
    expect(jobs[0]!.tools.some(tool => tool.name === 'collect_results')).toBe(false)
  })
})

describe('stack-13: a gate follows the tools a session holds, never the turn kind', () => {
  const every = ['file_read', 'file_create_copy', 'file_move', 'open_page', 'app_press', 'app_set', 'desktop_sequence', 'search_web']
  it('a lookup session holding files and desktop tools keeps their gates; one holding neither gets none', async () => {
    for (const kind of ['lookup'] as const) {
      const holds = sessionRules({ ...base, kind, tools: every })
      expect(count(holds, 'the app asks them first'), kind).toBe(1)
      expect(holds).toContain(`Your files live in ${native.cwd}`)
      expect(holds).not.toMatch(/approval card|Foreground control/)
      expect(holds).not.toContain('file_create_copy (name plus fromPath)')
      const bare = sessionRules({ desktop: false, kind, tools: ['search_web', 'read_pages'] })
      expect(bare).not.toContain('the app asks them first')
      expect(bare).not.toContain('Deleting a file of theirs')
    }
  })
})

describe('pgen: abilities are named only for the tool groups on the menu', () => {
  const flags = (tools: readonly string[]): SessionFlags => ({ desktop: false, tools })
  it('a menu without web tools names no web ability, file_move names work on their files, an empty menu adds no clause', () => {
    const files = promptParts(flags(['file_read', 'find_files'])).canDo
    expect(files).not.toMatch(/web|page/i)
    expect(promptParts(flags(['file_move'])).canDo).toMatch(/their files/)
    expect(promptParts(flags(['search_web'])).canDo).toMatch(/web/)
    expect(promptParts(flags([])).canDo).toBe('')
    expect(sessionRules(flags([]))).toBe([promptParts(flags([])).who, SPEAK_RULE, promptParts(flags([])).gates].join('\n'))
  })
  it('no clause of what it can do names a tool, and a group is named once however many of its tools are offered', () => {
    const menu = [...NOTE_MENU, ...LANE_MENU, ...DECK_MENU, 'file_move', 'schedule', 'work_calculate', 'new_bot']
    const canDo = promptParts(flags(menu)).canDo
    for (const name of menu) expect(canDo, name).not.toContain(name)
    expect(canDo.match(/their files/g)).toHaveLength(1)
  })
  it('the desktop, page and open-document tools each add one ability row and nothing else to the system, on a lookup and on work alike', () => {
    const rows = { [DESK]: ['app_read', 'open_app', 'desktop_sequence'], 'fill in and press through web pages': ['page_steps', 'press_point', 'choose'], 'edit the document they have open': ['edit_live_document'] }
    for (const [row, tools] of Object.entries(rows)) for (const kind of ['work', 'lookup'] as const) {
      const without = sessionRules({ desktop: false, kind, tools: ['search_web'] })
      const withTools = sessionRules({ desktop: false, kind, tools: ['search_web', ...tools] })
      expect(count(withTools, row), `${row} ${kind}`).toBe(1)
      expect(count(without, row)).toBe(0)
      const added = withTools.split('\n').filter(line => !without.split('\n').includes(line))
      expect(added.filter(line => !line.startsWith('You can ') && !line.startsWith('Words for people take reader people and stay for them to send.')), `${row} ${kind}`).toEqual([])
      for (const name of tools) expect(withTools, name).not.toContain(name)
    }
  })
})
