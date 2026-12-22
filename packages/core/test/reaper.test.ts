import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPidLedger, sweepStaleEnginePids, type LedgerEntry, type ProcessProbe } from '../src/engine/reaper.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const T = 1_753_900_000_000

let file: string
beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), 'engram-reaper-')), 'engine-pids.json')
})

const ledger = (...entries: LedgerEntry[]) => writeFile(file, JSON.stringify(entries))

const ledgerPids = async (): Promise<number[]> => {
  try {
    return (JSON.parse(await readFile(file, 'utf8')) as LedgerEntry[]).map((e) => e.pid)
  } catch {
    return [-1]
  }
}
const until = async (check: () => Promise<boolean>, ms = 30_000): Promise<void> => {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 25))
  }
}

function probeOf(
  answers: Record<number, { createdAt: number; commandLine: string | null } | null | 'throw'>,
): ProcessProbe & { killedPids: number[]; groups: (number | undefined)[] } {
  const killedPids: number[] = [], groups: (number | undefined)[] = []
  return {
    killedPids, groups,
    async inspect(pid) {
      const answer = answers[pid]
      if (answer === 'throw') throw new Error('probe blind')
      return answer ?? null
    },
    kill(pid, group) {
      killedPids.push(pid)
      groups.push(group)
    },
  }
}

describe('sweepStaleEnginePids', () => {
  it('awaits asynchronous termination and retains failures for a later sweep', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: { createdAt: T, commandLine: 'claude' } })
    let finish: (() => void) | undefined
    probe.kill = () => new Promise<void>(resolve => { finish = resolve })
    let done = false
    const pending = sweepStaleEnginePids(file, probe).then(result => { done = true; return result })
    await until(async () => !!finish)
    expect(done).toBe(false)
    finish!()
    expect((await pending).killed).toEqual([100])
    await until(async () => (await ledgerPids()).length === 0)
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' })
    probe.kill = async () => { throw new Error('unavailable') }
    expect((await sweepStaleEnginePids(file, probe)).killed).toEqual([])
    expect(await ledgerPids()).toEqual([100])
  })
  it('kills only on full agreement: alive + same birth + engine-looking', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude --output-format stream-json' })
    const probe = probeOf({ 100: { createdAt: T + 3_000, commandLine: 'claude --output-format stream-json' } })
    const { killed, released } = await sweepStaleEnginePids(file, probe)
    expect(killed).toEqual([100])
    expect(released).toEqual([])
    expect(probe.killedPids).toEqual([100])
  })

  it('ends the group of a runtime that led one, the Codex app server included, and only the pid of one that did not', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: '/runtimes/codex -c', group: 100 }, { pid: 101, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: { createdAt: T, commandLine: '/runtimes/codex app-server -c features.hooks=false' }, 101: { createdAt: T, commandLine: 'claude' } })
    expect(await sweepStaleEnginePids(file, probe)).toEqual({ killed: [100, 101], released: [] })
    expect(probe.groups).toEqual([100, undefined])
  })

  it('A REUSED PID IS RELEASED, NEVER KILLED — birth time is the guard', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: { createdAt: T + 60_000, commandLine: 'claude' } })
    const { killed, released } = await sweepStaleEnginePids(file, probe)
    expect(killed).toEqual([])
    expect(released).toEqual([100])
    expect(probe.killedPids).toEqual([])
  })

  it('a command line that reads as someone else restrains the kill', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: { createdAt: T + 1_000, commandLine: 'notepad.exe important.txt' } })
    const { killed, released } = await sweepStaleEnginePids(file, probe)
    expect(killed).toEqual([])
    expect(released).toEqual([100])
  })

  it('an unreadable command line falls back to the pid+time double check', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: { createdAt: T + 1_000, commandLine: null } })
    expect((await sweepStaleEnginePids(file, probe)).killed).toEqual([100])
  })

  it('already-dead entries are released and the ledger empties', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' }, { pid: 101, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: null, 101: null })
    const { killed, released } = await sweepStaleEnginePids(file, probe)
    expect(killed).toEqual([])
    expect(released.sort()).toEqual([100, 101])
    await new Promise((r) => setTimeout(r, 100))
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([])
  })

  it('a blind probe keeps the entry for the next boot and touches nothing', async () => {
    await ledger({ pid: 100, startedAt: T, cmd: 'claude' })
    const probe = probeOf({ 100: 'throw' })
    const { killed, released } = await sweepStaleEnginePids(file, probe)
    expect(killed).toEqual([])
    expect(released).toEqual([])
    await new Promise((r) => setTimeout(r, 100))
    expect((JSON.parse(await readFile(file, 'utf8')) as LedgerEntry[]).map((e) => e.pid)).toEqual([100])
  })
})

describe('createPidLedger', () => {
  it('a spawn/exit round trip leaves the ledger empty on disk', async () => {
    const observer = createPidLedger(file)
    await new Promise((r) => setTimeout(r, 50))
    observer.onSpawn({ pid: 500, cmd: 'claude --version', startedAt: Date.now() })
    await until(async () => (await ledgerPids()).includes(500))
    expect((JSON.parse(await readFile(file, 'utf8')) as LedgerEntry[]).map((e) => e.pid)).toEqual([500])
    observer.onExit(500)
    await until(async () => (await ledgerPids()).length === 0)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([])
  })

  it('a runtime started while the last run is being swept is on disk after the sweep, and what the sweep ended is not', async () => {
    await ledger({ pid: 900, startedAt: T, cmd: 'claude' })
    let finish = (): void => {}, sweeping = (): void => {}
    const began = new Promise<void>(go => { sweeping = go })
    const probe = probeOf({ 900: { createdAt: T, commandLine: 'claude' } })
    probe.kill = () => new Promise<void>(go => { finish = go; sweeping() })
    const swept = sweepStaleEnginePids(file, probe), observer = createPidLedger(file, swept)
    await began
    observer.onSpawn({ pid: 901, cmd: 'codex', startedAt: Date.now(), group: 901 })
    finish()
    await swept
    await until(async () => (await ledgerPids()).includes(901))
    expect((JSON.parse(await readFile(file, 'utf8')) as LedgerEntry[]).map((e) => [e.pid, e.group])).toEqual([[901, 901]])
  })

  it('entries a crashed run left behind survive beside the new ones', async () => {
    await ledger({ pid: 900, startedAt: T, cmd: 'claude' })
    const observer = createPidLedger(file)
    await new Promise((r) => setTimeout(r, 100))
    observer.onSpawn({ pid: 901, cmd: 'claude', startedAt: Date.now() })
    await until(async () => (await ledgerPids()).length === 2)
    const pids = (JSON.parse(await readFile(file, 'utf8')) as LedgerEntry[]).map((e) => e.pid).sort()
    expect(pids).toEqual([900, 901])
  })
})
