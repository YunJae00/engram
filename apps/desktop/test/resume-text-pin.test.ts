import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addUnread, changeTasks, createTask, listTasks, updateTask, type AgentLoopResult, type VaultPaths } from 'core'
import { readResume, turnRecord } from '../src/main/record-store.js'

vi.mock('../src/main/flog.js', () => ({ flog: vi.fn() }))

type History = { role: string; text: string }[]
interface Io {
  resume(history: History): Promise<string>
  start(request: string, sameJob: boolean): Promise<void>
  observe(request: string, observed: { tool: string; args: Record<string, unknown>; observation: string }[]): Promise<void>
  say(text: string): Promise<void>
  end(request: string, result: AgentLoopResult, handed: string[]): Promise<void>
  unread(): Promise<string[]>
}

function recordIo(paths: VaultPaths, bot: string): Io {
  let job: string | undefined, record: ReturnType<typeof turnRecord> | undefined, observing = false
  return {
    resume: async history => { if (observing) await new Promise(done => setTimeout(done, 700)); return (await readResume(paths, bot, history)).text },
    start: async (request, sameJob) => {
      if (!sameJob || !job) { job = (await createTask(paths, request, bot)).id }
      await updateTask(paths, job, t => { t.state = 'running' })
      record = turnRecord(paths, bot, request)
      await record.start()
    },
    observe: async (_request, observed) => { observing = true; const last = observed.at(-1)!; await record!.observe(last.tool, last.observation) },
    say: async text => { await changeTasks(paths, tasks => { addUnread(tasks.find(one => one.id === job)!, text) }) },
    end: async (_request, result, handed) => { observing = false; await record!.end(result, handed); await updateTask(paths, job!, t => { t.state = result.asked ? 'waiting' : 'done' }) },
    unread: async () => (await readResume(paths, bot, [])).unread,
  }
}

async function scriptedTurns(io: Io): Promise<string[]> {
  const out: string[] = []
  const history: History = []
  const turn = async (request: string, result: AgentLoopResult | undefined, observed: { tool: string; observation: string }[] = [], said: string[] = [], sameJob = false) => {
    out.push(await io.resume(history))
    const handed = await io.unread()
    history.push({ role: 'user', text: request })
    await io.start(request, sameJob)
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
  await turn('The new annex, my library pin: 4471 is on the card', { answer: 'The annex opens 8 to 20 on weekdays.', fellBack: false, steps: [{ tool: 'open_page', args: { url: 'https://library.example/annex' }, observation: 'Annex: 8 to 20, pin 4471 accepted' }] }, [], [], true)
  await turn('Now draft a short note with all three', undefined, [{ tool: 'read_note', observation: 'Draft started for the hours note' }, { tool: 'file_read', observation: '{"sha256":"0","text":"hours"}' }])
  out.push(await io.resume(history))
  return out
}

let paths: VaultPaths
beforeEach(async () => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-06T01:02:03.000Z')); paths = { cache: await mkdtemp(join(tmpdir(), 'engram-resume-pin-')) } as VaultPaths })
afterEach(async () => { vi.useRealTimers(); await rm(paths.cache, { recursive: true, force: true }) })

it('gives every scripted turn the resume text pinned before step 4', async () => {
  const pinned = JSON.parse(await readFile(new URL('./fixtures/resume-text-pin.json', import.meta.url), 'utf8')) as string[]
  expect(await scriptedTurns(recordIo(paths, 'river'))).toEqual(pinned)
  expect(JSON.stringify(await listTasks(paths))).not.toContain('4471')
})
