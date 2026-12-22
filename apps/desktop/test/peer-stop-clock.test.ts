import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'
import { listTasks, openItems, type Engine, type ToolSessionJob } from 'core'
import { fakeClockEach } from './helpers/fake-clock.js'
import { runtimeMs } from './helpers/pinned-runtime.js'
import { botChannel } from '../src/shared/place.js'
import { peerDesk, said, type Step } from './peer-desk.js'

const { stopper } = await import('../src/main/turn-stop.js')

fakeClockEach()

const STOP_MS = 3_000

const never = (step: Step): Promise<never> => new Promise((_, stop) => step.stopped.addEventListener('abort', () => stop(new Error('aborted'))))

it('a stop at the root of a chain of three bots ends every job of the chain and empties the inboxes within 3 s on the clock', async () => {
  const desk = await peerDesk(['미르', '하람', '도경', '은솔'], async step => {
    if (step.bot === '미르') { await step.use('assign', { ask: '차례로', parts: [{ who: '하람', brief: '하람이 맡은 일' }, { who: '은솔', brief: '은솔이 맡은 일' }] }); return said('둘한테 맡겼어요.') }
    if (step.bot === '하람') { await step.use('ask_teammate', { who: '도경', question: '도경이 맡은 일' }); return said('도경한테 물어볼게요.') }
    return never(step)
  })
  await desk.chat('미르', '차례로 넘겨서 알아봐 줘')
  await vi.waitFor(() => expect(desk.turns.filter(turn => turn.peer).map(turn => turn.bot).sort()).toEqual(['도경', '은솔', '하람']))
  await vi.waitFor(async () => expect((await desk.jobs('하람'))[0]).toMatchObject({ state: 'waiting', awaitingEmployees: true }))
  vi.setSystemTime(new Date('2026-12-15T09:00:00.000Z'))
  const began = Date.now()
  await desk.stop('미르')
  await vi.advanceTimersByTimeAsync(1)
  expect(Date.now() - began).toBeLessThan(STOP_MS)
  expect((await listTasks(desk.paths)).map(task => task.state)).toEqual(['stopped', 'stopped', 'stopped', 'stopped'])
  await vi.waitFor(async () => expect(await openItems(desk.paths)).toEqual([]))
  expect(desk.tasks.activeChannels()).toEqual([])
  expect(desk.turns.filter(turn => turn.report)).toEqual([])
  expect((await listTasks(desk.paths)).filter(task => task.state === 'failed')).toEqual([])
})

const RUNTIME = "const {spawn}=require('node:child_process');const kid=spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});process.stdout.write('up');setInterval(()=>{},1000)\"],{stdio:['ignore','pipe','ignore'],windowsHide:true});kid.stdout.once('data',()=>process.stdout.write(kid.pid+'\\n'));setInterval(()=>{},1000)"
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

it('a stop while the lead step, an own part and two helpers each run a runtime ends all four and everything they started within 3 s, with one stop line and nothing failed, on both engine shapes', async () => {
  vi.useRealTimers()
  await mkdir(resolve('tmp'), { recursive: true })
  const outdir = await mkdtemp(resolve('tmp/stop-process-'))
  await writeFile(join(outdir, 'package.json'), '{"type":"module"}')
  await build({ entryPoints: ['apps/desktop/src/main/process-client.ts', 'apps/desktop/src/main/process-worker.ts'], outdir, platform: 'node', format: 'esm', bundle: true, alias: { core: resolve('packages/core/src/engine/spawn.ts') } })
  const { spawnRuntime, stopRuntimeProcesses } = await import(pathToFileURL(join(outdir, 'process-client.js')).href) as typeof import('../src/main/process-client.js')
  const shape = async (id: 'claude' | 'codex') => {
    const pids: number[] = [], signals: AbortSignal[] = []
    const runtime = async (signal: AbortSignal): Promise<never> => {
      const child = spawnRuntime({ command: process.execPath, args: ['-e', RUNTIME], signal, killTree: true })
      signals.push(signal)
      const closed = once(child, 'close')
      pids.push(Number(String((await once(child.stdout, 'data'))[0]).trim()), child.pid!)
      await closed
      throw new Error('aborted')
    }
    const engine = { id, desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } }, runTools: (job: ToolSessionJob) => { job.onStart?.(); return runtime(job.signal!) } } as unknown as Engine
    const desk = await peerDesk(['누리'], async step => {
      await step.use('build', { what: '마을 텃밭 배치도 문서' })
      await step.use('assign', { ask: '텃밭 모종 두 가지', parts: [{ brief: '상추 모종 심는 때' }, { brief: '고추 모종 심는 때' }] })
      return runtime(step.stopped)
    }, undefined, job => runtime(job.signal), engine)
    const chat = desk.chat('누리', '텃밭 배치도 만들고 모종 심는 때도 알아봐 줘').catch(() => undefined)
    await vi.waitFor(() => expect(pids).toHaveLength(8))
    expect(pids.every(alive)).toBe(true)
    const stop = stopper(desk.paths, { ends: () => [], channels: () => [], goal: () => '텃밭 배치도', abort: () => undefined, halt: channel => desk.tasks.stopChannel(channel) })
    const began = performance.now()
    await stop(botChannel(desk.bots['누리']!.id))
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]))
    expect(performance.now() - began).toBeLessThan(runtimeMs(STOP_MS))
    await chat
    await desk.idle()
    const jobs = await desk.jobs('누리')
    return { aborted: signals.map(signal => signal.aborted), states: jobs.map(job => job.state), parts: jobs.flatMap(job => job.team!.members.map(m => `${m.state} ${m.ended}`)), lines: (await desk.room('누리')).filter(line => !line.startsWith('나>') && !line.startsWith('→')) }
  }
  try {
    const claude = await shape('claude')
    expect(claude).toEqual({ aborted: [true, true, true, true], states: ['stopped'], parts: Array(3).fill('released stopped'), lines: ['멈췄어요.'] })
    expect(await shape('codex')).toEqual(claude)
  } finally { await stopRuntimeProcesses() }
})
