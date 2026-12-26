import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentTool, Engine, ToolSessionJob } from 'core'
import { answer, makePart, openWorld } from '../src/main/answer.js'
import { askedIn, spokenIn } from '../src/main/task-closing.js'
import { lookAsHelper } from '../src/main/helper-lanes.js'
import { appMenu } from '../src/main/app-menu.js'
import { readsIn } from '../src/shared/reads-korean.js'
import { Fault, faultKey, faultText } from '../src/shared/fault.js'
import { en } from '../src/renderer/src/i18n.js'
import { ko } from '../src/renderer/src/i18n-ko.js'
import { appendBotTurn } from '../../../packages/core/src/bots.js'
import { contextText, SESSION_BASE, roomLine } from '../../../packages/core/src/prompt.js'
import { roomLanguage } from '../../../packages/core/src/room-language.js'
import { continuationPrompt, type DelegatedTask } from '../../../packages/core/src/delegated-tasks.js'
import { fakeClock } from './helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const scratch: string[] = []
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'room-language-')); scratch.push(dir); return dir }
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
const fake = (lead: (job: ToolSessionJob) => Promise<string>): Engine => ({
  id: 'mock',
  desktopToolIsolation: true,
  detect: async () => ({ installed: true, loggedIn: true }),
  run: async function* () { yield { type: 'result', text: '' } },
  runTools: async (job: ToolSessionJob) => ({ answer: await lead(job) }),
}) as unknown as Engine
const KOREAN = roomLine('Korean'), ENGLISH = roomLine('English')

describe('the room\'s language is one fact, read from the person\'s own messages by script', () => {
  it('a room is Korean when the person wrote Korean, whatever the bot\'s last rows were', () => {
    const rows = [{ role: 'user', text: '창고 선반 치수 좀 재 줘' }, ...Array.from({ length: 6 }, (_, at) => ({ role: 'assistant', text: `| shelf | width |\n| A${at} | [spec](https://example.com/shelf/${at}) |` }))]
    expect(spokenIn(rows)).toBe('Korean')
    expect(spokenIn(rows, '3')).toBe('Korean')
  })

  it('a person who types English gets an English room, and one short English token does not turn a Korean room', () => {
    expect(spokenIn([{ role: 'user', text: 'Measure the storeroom shelves' }, { role: 'assistant', text: '선반은 90cm예요.' }], 'and the door?')).toBe('English')
    expect(spokenIn([{ role: 'user', text: '선반 치수 재 줘' }, { role: 'user', text: '문 폭도 알려줘' }], 'ok')).toBe('Korean')
    expect(roomLanguage(['선반 재 줘', 'now the door', 'and the window'])).toBe('Korean')
    expect(roomLanguage(['선반 재 줘', 'now the door', 'and the window', 'then the floor'])).toBe('English')
    expect(roomLanguage(['7', '?'])).toBe('')
  })

  it('the one context function writes the fact, and only when a language is known', () => {
    expect(contextText({ calendar: 'cal', language: 'Korean' })).toBe(`cal\n${KOREAN}`)
    expect(contextText({ calendar: 'cal', language: '' })).toBe('cal')
    expect(KOREAN).toBe('They write in Korean: write every sentence, role and brief in 해요체 Korean.')
    expect(ENGLISH).toBe('They write in English: write every sentence, role and brief in English.')
    expect(KOREAN).not.toMatch(/\blanguage\b/)
    expect(SESSION_BASE).toContain('a short sentence in their language')
  })
})

describe('every kind of session is told the room\'s language', () => {
  it('the lead, a group speaker, a result step and a continuation', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '네.' })
    const said = [{ role: 'user' as const, text: '창고 선반 치수 좀 재 줘' }, { role: 'assistant' as const, text: '| A | [spec](https://example.com/a) |' }]
    await answer({ ...await openWorld(await temp(), engine), history: [...said] }, '문 폭도', { tools: [] })
    await answer({ ...await openWorld(await temp(), engine), history: [...said], room: { id: 'room-1', name: '창고', speaker: '보람' } }, '문 폭도', { tools: [] })
    const task = { id: 't1', goal: '선반 치수', botId: 'b1', state: 'running', turns: 1, createdAt: '', updatedAt: '', approvals: [], log: [] } as unknown as DelegatedTask
    await answer({ ...await openWorld(await temp(), engine), history: [...said] }, continuationPrompt(task, 'report'), { tools: [], internal: true, result: true })
    await answer({ ...await openWorld(await temp(), engine), history: [...said] }, continuationPrompt(task, 'restart'), { tools: [], internal: true, waits: true })
    await answer({ ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: 'Measure the shelves' }] }, 'and the door', { tools: [] })
    expect(seen.map(job => job.prompt.includes(KOREAN))).toEqual([true, true, true, true, false])
    expect(seen[4]!.prompt).toContain(ENGLISH)
    expect(seen.some(job => job.system.includes(KOREAN))).toBe(false)
  })

  it('a teammate on a request gets the asking room\'s language, not its own room\'s', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '' })
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: 'Keep notes in English please' }] }
    await answer(world, 'Your part:\n선반 치수 찾기', { internal: true, role: 'teammate', teammate: { who: 'You are 솔.', rule: 'Hand back.' }, language: 'Korean', tools: [] })
    expect(seen[0]!.prompt).toBe(`${KOREAN}\nTask: Your part:\n선반 치수 찾기`)
  })

  it('the asking room\'s language comes from what the person wrote there, and from the ask when the room holds nothing of theirs', async () => {
    const world = await openWorld(await temp(), fake(async () => ''))
    await appendBotTurn(world.paths, world.botId, { role: 'user', text: '창고 선반 치수 좀 재 줘', at: '2026-12-25T01:00:00.000Z' })
    await appendBotTurn(world.paths, world.botId, { role: 'assistant', text: 'Shelf A is 90 cm wide and 40 cm deep.', at: '2026-12-25T01:00:05.000Z' })
    expect(await askedIn(world.paths, { botId: world.botId, goal: 'IKEA BILLY' })).toBe('Korean')
    expect(await askedIn(world.paths, { botId: 'nobody', goal: 'Measure the shelves' })).toBe('English')
  })

  it('an unnamed helper and the build step', async () => {
    const seen: ToolSessionJob[] = []
    const engine = fake(async job => { seen.push(job); return '90cm' })
    await lookAsHelper({ channel: 'bot:x', engine, workdir: await temp(), guided: false, toolsFor: async () => [], onStep: () => {} }, '창고 선반 표준 폭', 0)
    const world = { ...await openWorld(await temp(), engine), history: [{ role: 'user' as const, text: '선반 배치도 만들어 줘' }] }
    await makePart(world, 'shelves.xlsx', { what: 'shelf plan', lane: 'bot:x', signal: new AbortController().signal } as unknown as Parameters<typeof makePart>[2], [])
    expect(seen.map(job => job.prompt.includes(KOREAN))).toEqual([true, true])
    expect(source('main/team-runner.ts')).toContain('persona: memberPersona(me), context: { language }')
    expect(source('main/ipc.ts').split('language: turn.peer!.language').length).toBe(2)
  })
})

describe('a first sentence is stored as the first bubble only when it reads in the room\'s language', () => {
  const twoSteps = (first: string): Engine => fake(async job => {
    job.onToken?.(first)
    job.onReset?.('read_note')
    await job.tools[0]!.run({}, { task: '' })
    return '선반은 90cm예요.'
  })
  const shelf: AgentTool = { name: 'read_note', description: 'reads the shelf note', argsSchema: { type: 'object' }, acts: false, run: async () => '90cm' }
  const run = async (first: string, message: string) => {
    const kept: string[] = [], shown: string[] = []
    const world = await openWorld(await temp(), twoSteps(first))
    const ran = await answer(world, message, { tools: [shelf], onFirst: async text => { kept.push(text) }, onToken: text => { shown.push(text) } })
    return { kept, shown, ran, rows: world.history.filter(row => row.role === 'assistant').map(row => row.text) }
  }

  it('an English sentence in a Korean room is not stored and is never let out, like any later sentence before a tool call', async () => {
    const { kept, shown, ran, rows } = await run('Let me check the storeroom shelf note first.', '창고 선반 폭 알려줘')
    expect(kept).toEqual([])
    expect(shown).toEqual([])
    expect(ran.first).toBeUndefined()
    expect(rows).toEqual(['선반은 90cm예요.'])
  })

  it('a Korean sentence in a Korean room is stored as today, an English one in an English room too, and a Korean one there is not', async () => {
    expect((await run('선반 메모부터 볼게요.', '창고 선반 폭 알려줘')).kept).toEqual(['선반 메모부터 볼게요.'])
    expect((await run('Checking the shelf note.', 'How wide is the storeroom shelf?')).kept).toEqual(['Checking the shelf note.'])
    expect((await run('선반 메모부터 먼저 한번 볼게요.', 'How wide is the storeroom shelf?')).kept).toEqual([])
  })

  it('names, code and addresses in another script do not fail the check', () => {
    expect(readsIn('NVDA 시세를 `get_quote`로 볼게요.', 'Korean')).toBe(true)
    expect(readsIn('Asking 지민 and 서연 now.', 'English')).toBe(true)
    expect(readsIn('I will look at the note.', 'Korean')).toBe(false)
    expect(readsIn('Je regarde la note tout de suite.', '')).toBe(true)
  })
})

describe('app text comes from the catalog', () => {
  const keys = (text: string) => [...text.matchAll(/say\('([^']+)'/g)].map(match => match[1]!)

  it('every tray and menu label is a catalog key with a Korean and an English line', () => {
    for (const file of ['main/tray.ts', 'main/app-menu.ts']) {
      const text = source(file)
      expect(text, file).not.toMatch(/label: ['`"]|setToolTip\(['`"]/)
      for (const key of keys(text)) { expect(en, key).toHaveProperty([key]); expect(ko, key).toHaveProperty([key]) }
    }
    expect(source('main/index.ts')).not.toMatch(/label: ['`"]/)
    const labels: string[] = []
    const walk = (items: ReturnType<typeof appMenu>): void => { for (const item of items) { if (item.type !== 'separator') labels.push(item.label ?? ''); if (Array.isArray(item.submenu)) walk(item.submenu) } }
    walk(appMenu(key => (ko as Record<string, string>)[key]!))
    expect(labels.length).toBeGreaterThan(20)
    for (const label of labels) expect(label === 'Openus' || /[가-힣]/.test(label), label).toBe(true)
  })

  it('every error the main process throws for the sign-in, install and connection screens carries a catalog key', () => {
    for (const file of ['main/claude-runtime.ts', 'main/engine-signin.ts', 'main/setup-connection.ts']) expect(source(file), file).not.toMatch(/new Error\(|message: ['`]|publish\(login, '[a-z]+', ['`]/)
    expect(source('main/engine-claude.ts')).not.toMatch(/ok: false, message: ['`]/)
    expect(source('main/brain-connections.ts').match(/new Error\(/g)).toHaveLength(2)
    const coded = ['main/claude-runtime.ts', 'main/engine-signin.ts', 'main/engine-claude.ts', 'main/brain-connections.ts', 'main/setup-connection.ts'].flatMap(file => [...source(file).matchAll(/(?:new Fault|faultText)\('([^']+)'/g)].map(match => match[1]!))
    expect(coded.length).toBeGreaterThan(12)
    for (const key of coded) { expect(en, key).toHaveProperty([key]); expect((ko as Record<string, string>)[key], key).toMatch(/[가-힣]/) }
    for (const code of [...source('main/brain-connections.ts').matchAll(/new ConnectionError\('([^']+)'/g)].map(match => match[1]!)) expect((ko as Record<string, string>)[`connection.${code}`], code).toMatch(/[가-힣]/)
  })

  it('a coded error keeps its key across the wire and an uncoded one has none', () => {
    const wired = `Error invoking remote method 'claude:install': Error: ${new Fault('fault.claudeVerify', 'Claude package verification failed.').message}`
    expect(faultKey(wired)).toBe('fault.claudeVerify')
    expect(faultKey(faultText('onboard.signInUnfinished'))).toBe('onboard.signInUnfinished')
    expect(faultKey('Error invoking remote method \'settings:set\': Error: EACCES: permission denied')).toBeUndefined()
  })

  it('the renderer shows a main-process error only through the one catalog function', () => {
    const shown = /(?:setError|showToast|fail)\([^\n]*\b(?:cause|error|err)\b[^\n]*\.message/
    for (const file of ['components/InstallClaude.tsx', 'views/Onboarding.tsx', 'components/EngineSettings.tsx', 'components/AccountProfiles.tsx', 'components/ResetSettings.tsx', 'components/WebPane.tsx', 'views/VoicePill.tsx', 'views/SettingsView.tsx', 'state.tsx', 'lib/connectionStatus.ts']) {
      const text = source(`renderer/src/${file}`)
      expect(text, file).not.toMatch(shown)
      expect(text, file).toContain('apiErrorText')
    }
    expect(source('renderer/src/lib/errorText.ts')).toContain('return t(otherwise)')
  })
})
