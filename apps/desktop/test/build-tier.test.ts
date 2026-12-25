import './helpers/as-mac.js'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Engine, ToolSessionJob, ToolSessionResult } from 'core'
import { answer, openWorld } from '../src/main/answer.js'
import { fitMachine } from '../src/main/runner.js'
import { BUILD_TOOL } from '../../../packages/core/src/prompt.js'
import { chatMenu, roleMenu } from '../src/main/tool-kit.js'
import { appLeadJob, appWorld, scratchRoot } from './app-jobs.js'
import { fakeClockEach } from './helpers/fake-clock.js'
import { ownWork } from './helpers/own-work.js'
import { placeOfWorld } from '../src/main/answer.js'
fakeClockEach()
vi.mock('electron', async () => (await import('./app-jobs.js')).mocks.electron())
vi.mock('../src/main/office-host.js', async original => (await import('./app-jobs.js')).mocks.office(await original()))
vi.mock('../src/main/brain-connections.js', async original => (await import('./app-jobs.js')).mocks.brain(await original()))

const names = (tools: { name: string }[]): string[] => tools.map(tool => tool.name).sort()
const noAttachments = { context: '', paths: [], evidencePaths: [], tools: [] }
const READS = [
  'app_read', 'app_text', 'ask_peer', 'ask_person', 'assign', 'build', 'choose', 'connect', 'desk_activity', 'excel_read',
  'excel_workbooks', 'file_move', 'file_read', 'file_read_package', 'file_read_workbook', 'find_files', 'find_procedure', 'friend', 'hover',
  'keep_in_mind', 'list_apps', 'list_windows', 'look', 'look_desktop', 'notifications', 'open_page', 'outlook_calendar', 'outlook_mail',
  'outlook_read', 'page_each', 'page_steps', 'permission_state', 'ppt_read', 'preferences', 'press', 'press_key', 'press_point', 'propose_edit',
  'propose_note', 'read_attachment', 'read_desktop', 'read_live_document', 'read_note', 'read_open_page', 'reveal', 'room', 'run_procedure', 'schedule',
  'scroll', 'search_chats', 'search_memory', 'search_web', 'standing_approvals', 'steer', 'stop', 'team', 'teammate_settings',
  'type_text', 'upload_file', 'use_app', 'use_connector', 'verify', 'wait_for', 'word_read', 'work_calculate',
]
const BUILD_CLASSES: Record<string, string[]> = {
  'document or file': ['capture_evidence', 'compose_live_document', 'edit_live_document', 'excel_write', 'file_create_copy', 'file_create_workbook', 'file_edit_package', 'ppt_build', 'ppt_edit', 'render_file', 'word_edit', 'word_write'],
  'use Office': ['outlook_draft'],
  'how-to': ['find_skills', 'keep_how_to', 'open_skill'],
}
const APP_ACTS = ['app_press', 'app_set', 'desktop_action', 'desktop_sequence', 'open_app', 'system_volume']
const ACTS = [...Object.values(BUILD_CLASSES).flat(), ...APP_ACTS]
const OFFICE_READS = ['excel_read', 'excel_workbooks', 'outlook_calendar', 'outlook_mail', 'outlook_read', 'ppt_read', 'read_live_document', 'word_read']
const OFFICE = 'use Office'
const READ_SHAPED = /_(read|mail|calendar|list)$|^app_text$|^list_|^read_/

it('every tool says whether it acts on the computer, the chat menu is exactly the tools that do not apart from the Office ones, and a tool that writes a file never reaches it', async () => {
  const root = await scratchRoot('build-tier-menu')
  for (const engineId of ['claude', 'codex'] as const) {
    const app = await appWorld(engineId, join(root, engineId))
    const full = await app.toolSet({ channel: app.channel, native: undefined, attachments: { ...noAttachments, tools: [{ name: 'read_attachment', acts: false, description: '', argsSchema: {}, run: async () => '' }] }, primary: true })
    expect(full.filter(tool => typeof tool.acts !== 'boolean').map(tool => tool.name), engineId).toEqual([])
    expect(Object.fromEntries(full.map(tool => [tool.name, tool.acts])), engineId).toEqual(Object.fromEntries([...READS.map(name => [name, false]), ...ACTS.map(name => [name, true])]))
    expect(names(chatMenu(full)), engineId).toEqual(READS.filter(name => !OFFICE_READS.includes(name)).sort())
    expect(names(full.filter(tool => tool.buildOnly)), engineId).toEqual(expect.arrayContaining(OFFICE_READS))
    expect(full.find(tool => tool.name === 'capture_evidence')?.acts, engineId).toBe(true)
  }
}, 60_000)

it('no tool on the computer is out of the lead\'s reach: reading ones are on its own menu, the ones acting in another app are use_app\'s, Office ones and each other acting one belong to a kind build says it covers', async () => {
  const root = await scratchRoot('build-tier-reach')
  for (const engineId of ['claude', 'codex'] as const) {
    const world = await appWorld(engineId, join(root, engineId))
    const full = await world.toolSet({ channel: world.channel, native: undefined, attachments: noAttachments, primary: true })
    const lead = (await appLeadJob(world, { message: '거래처 견적 메일 온 거 있는지 확인해 줄래?' })).job.tools.map(tool => tool.name.replace(/^mcp__[^_]+__/, ''))
    const acting = full.filter(tool => tool.acts !== false).map(tool => tool.name)
    expect(acting.length, engineId).toBeGreaterThan(0)
    expect(lead, engineId).toContain('build')
    expect(lead, engineId).toContain('use_app')
    expect(full.find(tool => tool.name === 'use_app')!.description, engineId).toContain('non-Office app on this computer')
    for (const name of acting.filter(name => !APP_ACTS.includes(name))) {
      const kind = Object.entries(BUILD_CLASSES).find(([, members]) => members.includes(name))?.[0]
      expect(kind, `${engineId}: ${name} has no kind in build's description`).toBeDefined()
      expect(BUILD_TOOL.description, name).toContain(kind!)
    }
    const office = full.filter(tool => tool.buildOnly).map(tool => tool.name)
    expect(office, engineId).toEqual(expect.arrayContaining(OFFICE_READS))
    expect(BUILD_TOOL.description).toContain(OFFICE)
    for (const name of office) expect(lead, `${engineId}: ${name}`).not.toContain(name)
    const reading = full.map(tool => tool.name).filter(name => READ_SHAPED.test(name) && !office.includes(name))
    expect(reading, engineId).toEqual(expect.arrayContaining(['list_apps', 'read_desktop', 'app_read', 'app_text']))
    expect(names(chatMenu(full)), engineId).toEqual(expect.arrayContaining(reading))
    expect(lead, engineId).toEqual(expect.arrayContaining(reading))
  }
}, 60_000)

it('a tool that does not say whether it acts stays off the chat menu', () => {
  const unsaid = { name: 'save_summary', description: '', argsSchema: {}, run: async () => '' }
  expect(chatMenu([unsaid, { ...unsaid, name: 'read_summary', acts: false }, { ...unsaid, name: 'write_summary', acts: true }, { ...unsaid, name: 'read_sheet', acts: false, buildOnly: true }]).map(tool => tool.name)).toEqual(['read_summary'])
})

it('one role menu keeps the lead and teammate tool boundaries; a teammate on a part, named or not, starts, steers and stops no job and changes no room, and a reading part only reads', () => {
  const base = { description: '', argsSchema: {}, run: async () => '' }
  const tool = (name: string, acts = false, buildOnly = false) => ({ ...base, name, acts, buildOnly })
  const tools = [tool('search_web'), tool('open_page'), tool('assign'), tool('steer'), tool('stop'), tool('ask_teammate'), tool('team'), tool('schedule'), tool('room'), tool('friend'), tool('ask_peer'), tool('hand_back'), tool('file_create', true), tool('excel_read', false, true)]
  expect(roleMenu(tools, 'lead').map(one => one.name)).toEqual(['search_web', 'open_page', 'assign', 'steer', 'stop', 'ask_teammate', 'team', 'schedule', 'room', 'friend', 'ask_peer', 'hand_back'])
  expect(roleMenu(tools, 'teammate').map(one => one.name)).toEqual(['search_web', 'open_page', 'ask_teammate', 'hand_back'])
  expect(roleMenu(tools, 'teammate', true).map(one => one.name)).toEqual(['search_web', 'open_page'])
})

type Script = (job: ToolSessionJob) => Promise<ToolSessionResult>
const scripted = (jobs: ToolSessionJob[], lead: Script, build: Script): Engine => ({
  id: 'claude', desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => { jobs.push(job); return job.tier === 'big' ? build(job) : lead(job) },
}) as unknown as Engine
const held = (job: ToolSessionJob): Promise<ToolSessionResult> => new Promise(done => job.signal?.addEventListener('abort', () => done({ answer: '' }), { once: true }))
const handOff = async (job: ToolSessionJob, said: string, what: string): Promise<ToolSessionResult> => {
  job.onToken?.(said)
  await job.tools.find(tool => tool.name === 'build')!.run({ what })
  return { answer: '' }
}

async function world(name: string, engine: Engine) {
  const root = await scratchRoot(name)
  const one = await openWorld(root, engine)
  await fitMachine(one, root, {}, [], () => undefined)
  return one
}

it('a summary of a named file stays on the small lead, and a slide deck goes to the big tier once, after the lead calls build, with its sentence kept as the first line', async () => {
  const jobs: ToolSessionJob[] = []
  const engine = scripted(jobs, async job => /슬라이드/.test(job.prompt) ? handOff(job, '발표 자료 만들게요.', '분기 실적 슬라이드') : (job.onToken?.('세 줄로 줄였어요.'), { answer: '세 줄로 줄였어요.' }), async job => { job.onToken?.('다 만들었어요.'); return { answer: '다 만들었어요.' } })
  const summary = await answer(await world('build-tier-summary', engine), '회의메모.txt 내용 세 줄로 줄여줘')
  expect(jobs.map(job => job.tier)).toEqual(['small'])
  expect(summary.trace.built).toBeUndefined()
  expect(summary.trace.final.text).toBe('세 줄로 줄였어요.')
  const deckWorld = await world('build-tier-deck', engine), ask = '분기 실적으로 슬라이드 다섯 장 만들어줘', work = await ownWork(deckWorld, ask)
  const deck = await answer(deckWorld, ask)
  expect((await work.part()).result).toBe('다 만들었어요.')
  expect(jobs.map(job => job.tier)).toEqual(['small', 'small', 'big'])
  expect(names(jobs[1]!.tools)).toEqual(expect.arrayContaining([...names(jobs[0]!.tools), 'build']))
  expect(jobs[1]!.tools.map(tool => tool.name).filter(name => ACTS.includes(name))).toEqual([])
  expect(jobs[1]!.native).toBeUndefined()
  expect(jobs[2]!.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['file_create_copy', 'file_edit_package', 'desktop_action', 'search_web']))
  expect(jobs[2]!.tools.map(tool => tool.name)).not.toContain('build')
  expect(jobs[2]!.prompt).toContain('"분기 실적 슬라이드"')
  expect(deck.trace.first?.text).toBe('발표 자료 만들게요.')
  expect(deck.trace.final.text).toBe('발표 자료 만들게요.')
  expect(deckWorld.history.filter(row => row.role === 'assistant' && row.text).map(row => row.text)).toEqual(['발표 자료 만들게요.'])
}, 60_000)

it('stop ends the work in either step: during the small lead no build runs, and a stop of the room during the own part ends the part as stopped', async () => {
  const early: ToolSessionJob[] = [], stopLead = new AbortController()
  const leadHeld = scripted(early, async job => { job.onToken?.('찾아볼게요.'); setTimeout(() => stopLead.abort(), 10); return held(job) }, held)
  const first = await answer(await world('build-tier-stop-lead', leadHeld), '지난달 출장비 정리해서 엑셀로 만들어줘', { signal: stopLead.signal })
  expect([first.trace.end, early.map(job => job.tier)]).toEqual(['stop', ['small']])
  const late: ToolSessionJob[] = []
  let building = (): void => undefined
  const started = new Promise<void>(go => { building = go })
  const buildHeld = scripted(late, job => handOff(job, '엑셀 파일 만들게요.', '출장비 표'), job => { building(); return held(job) })
  const lateWorld = await world('build-tier-stop-build', buildHeld), ask = '지난달 출장비 정리해서 엑셀로 만들어줘', work = await ownWork(lateWorld, ask)
  const second = await answer(lateWorld, ask)
  await started
  await lateWorld.team!.stop(placeOfWorld(lateWorld).channel)
  expect(second.trace.end).toBe('done')
  expect(late.map(job => job.tier)).toEqual(['small', 'big'])
  expect((await work.parts()).map(m => ({ state: m.state, ended: m.ended }))).toEqual([{ state: 'released', ended: 'stopped' }])
}, 60_000)

it('a teammate added in the turn with no part blocks the first own reading or build call of either step once, with the fact', async () => {
  const run = (job: ToolSessionJob, name: string, args: Record<string, unknown>) => job.tools.find(tool => tool.name === name)!.run(args, { task: '' })
  const seen: string[] = []
  const leadAdds: ToolSessionJob[] = []
  const lead = scripted(leadAdds, async job => {
    if (job.prompt.includes('"unfinished"')) return { answer: '' }
    await run(job, 'team', { add: [{ name: 'Pine', role: 'fares' }] })
    seen.push(await run(job, 'build', { what: 'fare table' }))
    return { answer: 'ok' }
  }, async () => ({ answer: 'made' }))
  const leadWorld = await world('build-tier-added-lead', lead)
  await ownWork(leadWorld, 'add Pine and have them compare ferry fares')
  await answer(leadWorld, 'add Pine and have them compare ferry fares')
  expect(leadAdds.map(job => job.tier)).toEqual(['small', 'small'])
  expect(seen[0]).toMatch(/"refused".*"Pine"/)
  const buildAdds: ToolSessionJob[] = []
  const build = scripted(buildAdds, job => handOff(job, 'Starting.', 'fare table'), async job => {
    if (job.prompt.includes('"unfinished"')) return { answer: '' }
    await run(job, 'team', { add: [{ name: 'Cedar', role: 'fares' }] })
    seen.push(await run(job, 'search_web', { query: 'ferry fares' }))
    return { answer: 'made' }
  })
  const buildWorld = await world('build-tier-added-build', build), work = await ownWork(buildWorld, 'add Cedar and have them compare ferry fares')
  await answer(buildWorld, 'add Cedar and have them compare ferry fares')
  await work.part()
  expect(buildAdds.map(job => job.tier)).toEqual(['small', 'big', 'big'])
  expect(seen[1]).toMatch(/"refused".*"Cedar"/)
}, 60_000)

it('a turn that ends while a teammate it added holds no part gets one more round with that fact, once; nothing said there keeps the answer, words written there with no part handed over are shown nowhere, and a turn that added nobody gets no extra round', async () => {
  const run = (job: ToolSessionJob, name: string, args: Record<string, unknown>) => job.tools.find(tool => tool.name === name)!.run(args, { task: '' })
  const jobs: ToolSessionJob[] = []
  const engine = scripted(jobs, async job => {
    if (job.prompt.includes('"unfinished"')) return { answer: '' }
    if (/Wren/.test(job.prompt)) await run(job, 'team', { add: [{ name: 'Wren', role: 'museum hours' }] })
    await run(job, 'teammate_settings', { teammate: 'Wren', instructions: 'check the opening hours of two museums' })
    job.onToken?.('Wren is on the team.')
    return { answer: 'Wren is on the team.' }
  }, async () => ({ answer: 'made' }))
  const added = await answer(await world('build-tier-owed', engine), 'make a teammate called Wren and get them to look up two museums')
  expect(jobs.length).toBe(2)
  const fact = JSON.parse(jobs[1]!.prompt.slice(jobs[1]!.prompt.indexOf('{'))) as { unfinished: { added: string[]; work: string } }
  expect(fact.unfinished.added).toEqual(['Wren'])
  expect(jobs[1]!.prompt).not.toMatch(/[가-힣]/)
  expect(added.trace.final.text).toBe('Wren is on the team.')
  jobs.length = 0
  const shown: string[] = []
  const talking = scripted(jobs, async job => {
    if (job.prompt.includes('"unfinished"')) { job.onToken?.('Finch has nothing to do yet.'); return { answer: 'Finch has nothing to do yet.' } }
    await run(job, 'team', { add: [{ name: 'Finch', role: 'tide tables' }] })
    job.onToken?.('Finch is on the team.')
    return { answer: 'Finch is on the team.' }
  }, async () => ({ answer: 'made' }))
  const plain = await answer(await world('build-tier-owed-talk', talking), 'make a teammate called Finch for tide tables', { onToken: text => { shown.push(text) } })
  expect(jobs.length).toBe(2)
  expect(plain.trace.final.text).toBe('Finch is on the team.')
  expect(shown).toEqual(['Finch is on the team.'])
  jobs.length = 0
  await answer(await world('build-tier-owed-none', engine), 'what are museum hours like on Mondays')
  expect(jobs.length).toBe(1)
}, 60_000)

it('a step whose only hand-off was refused gets one more round with that fact, and the reply is that round\'s text with the earlier claim as no bubble; a step whose hand-off started work gets no such round', async () => {
  const run = (job: ToolSessionJob, name: string, args: Record<string, unknown>) => job.tools.find(tool => tool.name === name)!.run(args, { task: '' })
  const jobs: ToolSessionJob[] = [], seen: string[] = []
  const claiming = scripted(jobs, async job => {
    if (job.prompt.includes('"unfinished"')) { job.onToken?.('I could not start the tide chart.'); return { answer: 'I could not start the tide chart.' } }
    seen.push(await run(job, 'build', { what: '' }))
    job.onToken?.('The tide chart is being made now.')
    return { answer: 'The tide chart is being made now.' }
  }, async () => ({ answer: 'made' }))
  const shown: string[] = [], firsts: string[] = []
  let resets = 0
  const refusedWorld = await world('build-tier-nothing-started', claiming)
  await ownWork(refusedWorld, 'draw me a tide chart for the harbour')
  const refused = await answer(refusedWorld, 'draw me a tide chart for the harbour', { onToken: text => { shown.push(text) }, onUnsaid: () => { resets++ }, onFirst: async text => { firsts.push(text) } })
  expect(JSON.parse(seen[0]!.split('\n')[0]!)).toEqual({ started: [], refused: [{ reason: 'no-what' }] })
  expect(jobs.map(job => job.tier)).toEqual(['small', 'small'])
  const fact = JSON.parse(jobs[1]!.prompt.slice(jobs[1]!.prompt.indexOf('{'))) as { unfinished: { started: unknown[]; reason: string } }
  expect(fact.unfinished.started).toEqual([])
  expect(jobs[1]!.prompt).not.toMatch(/[가-힣]/)
  expect(refused.trace.final.text).toBe('I could not start the tide chart.')
  expect(refused.trace.first?.text).toBe('I could not start the tide chart.')
  expect([refused.delegated, firsts, resets]).toEqual([undefined, [], 1])
  expect(shown).toEqual(['The tide chart is being made now.', 'I could not start the tide chart.'])
  expect(refusedWorld.history.filter(row => row.role === 'assistant').map(row => row.text)).toEqual(['I could not start the tide chart.'])
  jobs.length = 0
  const starting = scripted(jobs, job => handOff(job, 'Making the tide chart.', 'tide chart for the harbour'), async () => ({ answer: 'made' }))
  const startedWorld = await world('build-tier-started', starting), work = await ownWork(startedWorld, 'draw me a tide chart for the harbour')
  await answer(startedWorld, 'draw me a tide chart for the harbour')
  await work.part()
  expect(jobs.map(job => job.tier)).toEqual(['small', 'big'])
  expect(jobs.some(job => job.prompt.includes('"unfinished"'))).toBe(false)
}, 60_000)
