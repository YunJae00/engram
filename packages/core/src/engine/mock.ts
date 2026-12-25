import { readdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { jobKindOf } from '../jobs/prompts.js'
import type { Engine, EngineDetection, EngineEvent, EngineJobInput, ToolSessionJob, ToolSessionResult } from './types.js'

type MockResponse = string | ((prompt: string) => string)
const HEARD = '{{heard}}'
const BOARD = '{{board}}'
const quoted = (text: string): string => JSON.stringify(text).slice(1, -1)
interface ScriptStep { say?: string; tool?: string; args?: Record<string, unknown>; wait?: number; setup?: number; detach?: true }
interface Script { lead?: ScriptStep[]; part?: ScriptStep[]; turns?: Record<string, ScriptStep[][]> }

export class MockEngine implements Engine {
  readonly id = 'mock' as const
  readonly desktopToolIsolation = true

  constructor(
    private responses: Record<string, MockResponse> = {},
    private opts: { hangTimes?: number; gapMs?: number } = {},
  ) {
    const raw = responses['script']
    if (typeof raw !== 'string') return
    let script: Script
    try { script = JSON.parse(raw) as Script } catch { return }
    const played = new Set<string>()
    Object.defineProperty(this, 'runTools', { configurable: true, writable: true, value: (job: ToolSessionJob) => {
      const own = Object.entries(script.turns ?? {}).find(([name]) => job.sessionKey === name || [',', '.'].some(end => job.system.includes(`You are ${name}${end}`)))?.[1]
      if (own) return this.play(job, own.shift() ?? [])
      const key = job.sessionKey?.startsWith('team-') || job.tools.some(tool => tool.name === 'hand_back') ? job.sessionKey ?? 'part' : 'lead'
      if (played.has(key)) return Promise.resolve({ answer: '' })
      played.add(key)
      return this.play(job, key === 'lead' ? script.lead ?? [] : script.part ?? [])
    } })
  }

  private async play(job: ToolSessionJob, steps: readonly ScriptStep[]): Promise<ToolSessionResult> {
    const setup = steps.reduce((ms, step) => ms + (step.setup ?? 0), 0)
    if (setup) await new Promise(resolve => setTimeout(resolve, setup))
    job.onStart?.()
    let answer = ''
    const heard: string[] = [], board = /\nThe job board, from live state:\n([\s\S]*?)(?:\n\n|$)/.exec(job.prompt)?.[1] ?? ''
    if (JSON.stringify(steps).includes(HEARD)) job.onSteerable?.(async text => { heard.push(text); return true })
    for (const step of steps) {
      if (step.wait) await new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, step.wait); job.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true }) })
      if (step.say) { job.onToken?.(step.say); answer += step.say }
      if (!step.tool) continue
      const tool = job.tools.find(one => one.name === step.tool)
      if (!tool) return { answer, error: `missing ${step.tool}` }
      job.onReset?.(step.tool)
      answer = ''
      const args = JSON.parse(JSON.stringify(step.args ?? {}).replaceAll(HEARD, quoted(heard.join(' '))).replaceAll(BOARD, quoted(board))) as Record<string, unknown>
      if (step.detach) void tool.run(args).catch(() => undefined)
      else await tool.run(args)
    }
    job.onSteerable?.(null)
    return { answer }
  }

  private calls = 0

  static async fromDir(dir: string, opts: { gapMs?: number } = {}): Promise<MockEngine> {
    const responses: Record<string, MockResponse> = {}
    for (const file of await readdir(dir)) {
      const ext = extname(file)
      if (!['.json', '.md', '.txt'].includes(ext)) continue
      responses[file.slice(0, -ext.length)] = await readFile(join(dir, file), 'utf8')
    }
    return new MockEngine(responses, opts)
  }

  async detect(): Promise<EngineDetection> {
    return { installed: true, loggedIn: true }
  }

  async *run(job: EngineJobInput): AsyncIterable<EngineEvent> {
    this.calls += 1
    if (this.opts.hangTimes !== undefined && this.calls <= this.opts.hangTimes) {
      const budget = job.timeoutMs ?? 300_000
      const aborted = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), budget)
        job.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve(true)
          },
          { once: true },
        )
      })
      if (aborted) return
      yield { type: 'error', message: `[engram] timed out after ${budget}ms` }
      return
    }
    const kind = jobKindOf(job.prompt) ?? /^JOB: (\S+)/m.exec(job.prompt)?.[1] ?? 'default'
    const canned = (job.tier === 'big' ? this.responses[`${kind}.big`] : undefined) ?? this.responses[kind] ?? this.responses['default']
    if (canned === undefined) {
      yield { type: 'error', message: `mock: no canned response for job kind "${kind}"` }
      return
    }
    const text = (typeof canned === 'function' ? canned(job.prompt) : canned).replaceAll('{{task}}', /^Task: (.*)$/m.exec(job.prompt)?.[1] ?? '').replaceAll('{{done}}', /\nDone so far:\n([\s\S]*?)\n\nJOB:/.exec(job.prompt)?.[1] ?? '')
    const step = Math.max(1, Math.ceil(text.length / 4))
    for (let i = 0; i < text.length; i += step) {
      yield { type: 'token', text: text.slice(i, i + step) }
      await new Promise((resolve) => setTimeout(resolve, this.opts.gapMs ?? 20))
    }
    yield { type: 'result', text }
  }
}
