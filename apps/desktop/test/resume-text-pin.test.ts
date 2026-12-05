import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resumeCheckpoint, type AgentLoopResult, type VaultPaths } from 'core'
import { acknowledgeHanded, changeCheckpoint, checkpointResume, readCheckpoint } from '../src/main/bot-checkpoint.js'

vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))

type History = { role: string; text: string }[]
interface Io {
  resume(history: History): Promise<string>
  start(request: string): Promise<void>
  observe(request: string, observed: { tool: string; args: Record<string, unknown>; observation: string }[]): Promise<void>
  say(text: string): Promise<void>
  end(request: string, result: AgentLoopResult, handed: string[]): Promise<void>
  unread(): Promise<string[]>
}

function todayIo(paths: VaultPaths, bot: string): Io {
  return {
    resume: async history => checkpointResume(await readCheckpoint(paths, bot), history),
    start: request => changeCheckpoint(paths, bot, state => ({ ...state, context: resumeCheckpoint(request, { answer: '', steps: [], fellBack: false, incomplete: 'Turn started; inspect current state before resuming.' }) })),
    observe: async (request, observed) => { const context = resumeCheckpoint(request, { answer: '', steps: observed, fellBack: false, incomplete: 'Interrupted work may have changed the app. Verify before repeating any action.' }); await changeCheckpoint(paths, bot, state => ({ ...state, context })) },
    say: text => changeCheckpoint(paths, bot, state => ({ ...state, pending: [...new Set([...state.pending, text])] })),
    end: (request, result, handed) => acknowledgeHanded(paths, bot, handed, resumeCheckpoint(request, result)),
    unread: async () => (await readCheckpoint(paths, bot)).pending,
  }
}

async function scriptedTurns(io: Io): Promise<string[]> {
  const out: string[] = []
  const history: History = []
  const turn = async (request: string, result: AgentLoopResult | undefined, observed: { tool: string; observation: string }[] = [], said: string[] = []) => {
    out.push(await io.resume(history))
    const handed = await io.unread()
    history.push({ role: 'user', text: request })
    await io.start(request)
    const seen: { tool: string; args: Record<string, unknown>; observation: string }[] = []
    for (const one of observed) { seen.push({ ...one, args: {} }); if (seen.length > 8) seen.shift(); await io.observe(request, seen) }
    for (const text of said) await io.say(text)
    if (!result) return
    await io.end(request, result, handed)
    history.push({ role: 'assistant', text: result.answer })
  }
  const reads = Array.from({ length: 10 }, (_, i) => ({ tool: 'read_open_page', args: { url: `https://library.example/branch/${i}` }, observation: `Branch ${i}: open 9 to 18, closed on the first Monday` }))
  await turn('Gather the opening hours of the three riverside library branches', {
    answer: 'Two of the three branches are in; the east branch page did not load.',
    fellBack: false,
    incomplete: 'The east branch hours are still missing.',
    steps: [{ tool: 'collect_results', args: {}, observation: '{"results":{"north":"9-18","west":"10-19"},"missing":["east"]}' }, { tool: 'press', args: { target: 'Save list' }, observation: 'saved', committed: true }, ...reads],
  }, reads.slice(0, 3), ['Include the Saturday hours as well'])
  await turn('Keep going with the east branch', { answer: 'Which east branch do you mean, the old one or the new annex?', fellBack: false, asked: true, steps: [{ tool: 'search_web', args: { q: 'east branch library' }, observation: 'two results' }] })
  await turn('The new annex, my library pin: 4471 is on the card', { answer: 'The annex opens 8 to 20 on weekdays.', fellBack: false, steps: [{ tool: 'open_page', args: { url: 'https://library.example/annex' }, observation: 'Annex: 8 to 20, pin 4471 accepted' }] })
  await turn('Now draft a short note with all three', undefined, [{ tool: 'read_note', observation: 'Draft started for the hours note' }, { tool: 'file_read', observation: '{"sha256":"0","text":"hours"}' }])
  out.push(await io.resume(history))
  return out
}

let paths: VaultPaths
beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-06T01:02:03.000Z')); paths = { cache: await mkdtemp(join(tmpdir(), 'engram-resume-pin-')) } as VaultPaths })
afterEach(async () => { vi.useRealTimers(); await rm(paths.cache, { recursive: true, force: true }) })

it('gives every scripted turn the resume text pinned before step 4', async () => {
  const pinned = JSON.parse(await readFile(new URL('./fixtures/resume-text-pin.json', import.meta.url), 'utf8')) as string[]
  expect(await scriptedTurns(todayIo(paths, 'river'))).toEqual(pinned)
})
