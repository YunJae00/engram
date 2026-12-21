import { describe, expect, it, vi } from 'vitest'
import { SESSION_BASE, TURN_SETTLE_MS, type NativeTools, type ToolSessionJob } from 'core'
vi.mock('electron', () => ({ app: { getPath: () => 'C:/home' } }))
import { claimCodexWorkFolder, closeCodexSessions, openCodexSpare, runCodexNative, warmCodexSession, type CodexRpcFactory } from '../src/main/codex-native.js'
import { NATIVE_TOOLS_OFF, RUNTIME_TOOLS_OFF } from '../src/main/engine-codex.js'
import { startToolServer } from '../src/main/codex-tool-server.js'
import { fakeClockEach } from './helpers/fake-clock.js'
fakeClockEach()
type Data = Record<string, unknown>
type Script = (server: { notify(method: string, params: Data): void; request(method: string, params: Data): Promise<unknown> }) => Promise<void>
function fakeServer(script: Script, sent: { method: string; params: Data }[] = []): CodexRpcFactory {
  return (_options, notify, request) => {
    let turns = 0
    return {
    initialize: async () => {},
    shutdown: async () => {},
    send: async (method, params) => {
      sent.push({ method, params })
      if (method === 'thread/start') return { thread: { id: 't1' } }
      if (method === 'turn/start') {
        const turnId = `u${++turns}`
        setTimeout(() => void script({ notify: (m, p) => notify(m, { threadId: 't1', turnId, ...p }), request: (m, p) => request(m, { threadId: 't1', turnId, ...p }) }), 0)
        return { turn: { id: turnId } }
      }
      return {}
    },
    }
  }
}
function native(decide: NativeTools['decide']): NativeTools & { calls: string[]; results: string[] } {
  const calls: string[] = [], results: string[] = []
  return { cwd: 'C:/work/bot-1', readRoots: [], decide, calls, results, onCall: (name, input) => calls.push(`${name} ${String(input['command'] ?? input['file_path'])}`), onResult: (name, ok) => results.push(`${name} ${ok}`) }
}
const job = (hands: NativeTools): ToolSessionJob & { native: NativeTools } => ({ workdir: 'C:/vault' as ToolSessionJob['workdir'], system: 'system', prompt: 'Sum the column', tools: [], maxCalls: 10, native: hands })
const spec = (rpc: CodexRpcFactory) => ({ rpc, env: {}, config: [], instructions: 'rules', serve: () => {} })
const completed = (item: Data) => ['item/completed', { item }] as const
describe('ChatGPT with its own tools', () => {
  it('asks nothing before a command is wanted and answers a turn that needs none', async () => {
    const sent: { method: string; params: Data }[] = []
    const decide = vi.fn<NativeTools['decide']>(async () => ({ behavior: 'allow' }))
    const result = await runCodexNative(job(native(decide)), spec(fakeServer(async (server) => {
      server.notify(...completed({ id: 'm1', type: 'agentMessage', text: '28 hours' }))
      server.notify('turn/completed', { turn: { status: 'completed' } })
    }, sent)))
    expect(result).toEqual({ answer: '28 hours' })
    expect(decide).not.toHaveBeenCalled()
    const thread = sent.find(one => one.method === 'thread/start')!.params, turn = sent.find(one => one.method === 'turn/start')!.params
    expect(thread).toMatchObject({ cwd: 'C:/work/bot-1', approvalPolicy: 'untrusted', sandbox: 'workspace-write', developerInstructions: 'rules' })
    expect(turn).toMatchObject({ approvalPolicy: 'untrusted' })
    expect(turn['sandboxPolicy']).toEqual({ type: 'workspaceWrite', writableRoots: ['C:/work/bot-1'], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true })
  })
  it('cuts the turn for words sent mid-turn and starts the next turn of the same thread with them, keeping what was written, and stops offering once it ends', async () => {
    const sent: { method: string; params: Data }[] = []
    let cut: ((text: string) => Promise<boolean>) | null = null
    const offered: (typeof cut)[] = [], tokens: string[] = []
    let taken = false, turns = 0
    const result = await runCodexNative({ ...job(native(async () => ({ behavior: 'allow' }))), onToken: text => tokens.push(text), onSteerable: (one) => { cut = one; offered.push(one) } }, spec(fakeServer(async (server) => {
      if (++turns === 1) {
        server.notify('item/agentMessage/delta', { delta: 'This week: ' })
        taken = await cut!('Only tomorrow')
        server.notify('turn/completed', { turn: { status: 'interrupted' } })
        return
      }
      server.notify(...completed({ id: 'm1', type: 'agentMessage', text: 'Tomorrow: clear' }))
      server.notify('turn/completed', { turn: { status: 'completed' } })
    }, sent)))
    expect(result).toEqual({ answer: 'Tomorrow: clear' })
    expect(taken).toBe(true)
    expect(tokens).toEqual(['This week: '])
    expect(sent.map(one => one.method)).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'turn/start'])
    expect(sent.at(-1)!.params).toMatchObject({ threadId: 't1', input: [{ type: 'text', text: 'Only tomorrow', text_elements: [] }] })
    expect(sent.some(one => one.method === 'turn/steer')).toBe(false)
    expect(offered.at(-1)).toBeNull()
  })
  it('ends the commands of a cut turn only after the runtime reports the interrupted turn, so a command killed early never hands its output back', async () => {
    const order: string[] = []
    let cut: ((text: string) => Promise<boolean>) | null = null
    let turns = 0
    const server = fakeServer(async (one) => {
      if (++turns === 1) {
        one.notify('item/started', { item: { id: 'r1', type: 'commandExecution', command: 'python rows.py' } })
        await cut!('Count only the red rows')
        await new Promise(go => setTimeout(go, 50))
        order.push('reported')
        one.notify('turn/completed', { turn: { status: 'interrupted' } })
        return
      }
      one.notify(...completed({ id: 'm2', type: 'agentMessage', text: 'Red rows: 4' }))
      one.notify('turn/completed', { turn: { status: 'completed' } })
    })
    const rpc: CodexRpcFactory = (...args) => {
      const base = server(...args)
      return { ...base, send: async (method, params, timeout) => { order.push(method); return base.send(method, params, timeout) }, endCommands: async () => { order.push('endCommands'); return true }, kill: () => order.push('kill') }
    }
    const result = await runCodexNative({ ...job(native(async () => ({ behavior: 'allow' }))), onSteerable: (one) => { cut = one } }, spec(rpc))
    await vi.waitFor(() => expect(order).toContain('endCommands'))
    expect(result).toEqual({ answer: 'Red rows: 4' })
    expect(order.indexOf('endCommands')).toBeGreaterThan(order.indexOf('reported'))
    expect(order.indexOf('turn/interrupt')).toBeLessThan(order.indexOf('reported'))
    expect(order).not.toContain('kill')
  })
  it('starts the follow-up of a cut turn that ran no command at once, with no scan for commands, for every kind of mid-reply message', async () => {
    for (const words of ['Swap the lighthouse for the windmill', 'Add the windmill as well', 'By the way, how tall is a giraffe?']) {
      const order: string[] = []
      let cut: ((text: string) => Promise<boolean>) | null = null
      let turns = 0
      const server = fakeServer(async (one) => {
        if (++turns === 1) {
          one.notify('item/started', { item: { id: 'w1', type: 'mcpToolCall', tool: 'open_page' } })
          one.notify(...completed({ id: 'w1', type: 'mcpToolCall', tool: 'open_page' }))
          one.notify('item/agentMessage/delta', { delta: 'The lighthouse opened in ' })
          await cut!(words)
          one.notify('turn/completed', { turn: { status: 'interrupted' } })
          order.push('reported')
          return
        }
        one.notify(...completed({ id: 'w2', type: 'agentMessage', text: `Answered: ${words}` }))
        one.notify('turn/completed', { turn: { status: 'completed' } })
      })
      const rpc: CodexRpcFactory = (...args) => {
        const base = server(...args)
        return { ...base, send: async (method, params, timeout) => { order.push(method); return base.send(method, params, timeout) }, endCommands: async () => { order.push('ending'); return true }, kill: () => order.push('kill') }
      }
      const result = await runCodexNative({ ...job(native(async () => ({ behavior: 'allow' }))), onSteerable: (one) => { cut = one } }, spec(rpc))
      expect(result).toEqual({ answer: `Answered: ${words}` })
      expect(order).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'reported', 'turn/start'])
    }
  })
  it('starts the follow-up turn of a cut only once the cut turn\'s commands are gone, so a command the follow-up runs is never ended with them', async () => {
    const order: string[] = []
    let cut: ((text: string) => Promise<boolean>) | null = null
    let turns = 0
    const hands = { ...native(async () => ({ behavior: 'allow' })), onCall: () => undefined }
    const server = fakeServer(async (one) => {
      if (++turns === 1) {
        one.notify('item/started', { item: { id: 'x1', type: 'commandExecution', command: 'python tally.py --all' } })
        await cut!('Leave out the archived invoices')
        one.notify('turn/completed', { turn: { status: 'interrupted' } })
        return
      }
      order.push('follow-up command')
      one.notify('item/started', { item: { id: 'x2', type: 'commandExecution', command: 'python tally.py --live' } })
      one.notify(...completed({ id: 'x2', type: 'commandExecution', command: 'python tally.py --live', status: 'completed', exitCode: 0 }))
      one.notify(...completed({ id: 'm3', type: 'agentMessage', text: 'Live invoices: 9' }))
      one.notify('turn/completed', { turn: { status: 'completed' } })
    })
    const rpc: CodexRpcFactory = (...args) => {
      const base = server(...args)
      return { ...base, send: async (method, params, timeout) => { order.push(method); return base.send(method, params, timeout) }, endCommands: async () => { order.push('ending'); await new Promise(go => setTimeout(go, 40)); order.push('ended'); return true }, kill: () => order.push('kill') }
    }
    const result = await runCodexNative({ ...job(hands), onSteerable: (one) => { cut = one } }, spec(rpc))
    expect(result).toEqual({ answer: 'Live invoices: 9' })
    expect(order).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'ending', 'ended', 'turn/start', 'follow-up command'])
    expect(hands.results).toEqual(['Bash true'])
  })
  it('puts the first wanted command to the person, then restarts where approval is never widened', async () => {
    const answers: unknown[] = [], sent: { method: string; params: Data }[] = []
    const decide = vi.fn<NativeTools['decide']>(async () => ({ behavior: 'allow' }))
    let turns = 0
    const result = await runCodexNative(job(native(decide)), spec(fakeServer(async (server) => {
      if (++turns === 1) {
        answers.push(await server.request('item/commandExecution/requestApproval', { itemId: 'c1', kind: 'command', command: 'powershell.exe -Command "python sum.py"', commandActions: [{ type: 'unknown', command: 'python sum.py' }] }))
        server.notify('turn/completed', { turn: { status: 'interrupted' } })
        return
      }
      server.notify(...completed({ id: 'c2', type: 'commandExecution', command: 'python sum.py', status: 'completed', exitCode: 0 }))
      server.notify(...completed({ id: 'm1', type: 'agentMessage', text: '42' }))
      server.notify('turn/completed', { turn: { status: 'completed' } })
    }, sent)))
    expect(result).toEqual({ answer: '42' })
    expect(answers).toEqual([{ decision: 'decline' }])
    expect(decide).toHaveBeenCalledTimes(1)
    expect(decide.mock.calls[0]!.slice(0, 2)).toEqual(['Bash', { command: 'python sum.py' }])
    expect(sent.map(one => one.method)).toEqual(['thread/start', 'turn/start', 'turn/interrupt', 'turn/start'])
    expect(sent.filter(one => one.method === 'turn/start').map(one => one.params['approvalPolicy'])).toEqual(['untrusted', 'never'])
  })
  it('runs where approval is never asked once commands are already allowed', async () => {
    const sent: { method: string; params: Data }[] = []
    const hands = native(async () => ({ behavior: 'allow' }))
    hands.ready = () => true
    const answers: unknown[] = []
    await runCodexNative(job(hands), spec(fakeServer(async (server) => {
      answers.push(await server.request('item/commandExecution/requestApproval', { itemId: 'c1', kind: 'command', command: 'python sum.py', reason: 'retry without sandbox?' }))
      server.notify('turn/completed', { turn: { status: 'completed' } })
    }, sent)))
    expect(answers).toEqual([{ decision: 'decline' }])
    expect(sent.find(one => one.method === 'thread/start')!.params['approvalPolicy']).toBe('never')
  })
  it('asks once per turn: a refusal holds, escalations are never put to the person, and patches stay in the task folder', async () => {
    const answers: unknown[] = []
    const decide = vi.fn<NativeTools['decide']>(async (name, input) => ({ behavior: name === 'Write' && !String(input['file_path']).includes('Documents') ? 'allow' : 'deny' }))
    const hands = native(decide)
    await runCodexNative(job(hands), spec(fakeServer(async (server) => {
      answers.push(await server.request('item/commandExecution/requestApproval', { itemId: 'c0', kind: 'command', command: 'curl x', networkApprovalContext: { host: 'x' } }))
      answers.push(await server.request('item/commandExecution/requestApproval', { itemId: 'c1', kind: 'command', command: 'del report.xlsx' }))
      answers.push(await server.request('item/commandExecution/requestApproval', { itemId: 'c2', kind: 'command', command: 'dir' }))
      server.notify('item/started', { item: { id: 'f1', type: 'fileChange', changes: [{ path: 'C:/work/bot-1/out.md' }] } })
      answers.push(await server.request('item/fileChange/requestApproval', { itemId: 'f1' }))
      server.notify('item/started', { item: { id: 'f2', type: 'fileChange', changes: [{ path: 'C:/Users/me/Documents/x.md' }] } })
      answers.push(await server.request('item/fileChange/requestApproval', { itemId: 'f2' }))
      answers.push(await server.request('item/fileChange/requestApproval', { itemId: 'unknown' }))
      server.notify(...completed({ id: 'f2', type: 'fileChange', changes: [{ path: 'C:/Users/me/Documents/x.md' }], status: 'failed' }))
      server.notify('turn/completed', { turn: { status: 'completed' } })
    })))
    expect(answers).toEqual([{ decision: 'decline' }, { decision: 'decline' }, { decision: 'decline' }, { decision: 'accept' }, { decision: 'decline' }, { decision: 'decline' }])
    expect(decide.mock.calls.map(([name, input]) => `${name} ${String(input['command'] ?? input['file_path'])}`)).toEqual(['Bash del report.xlsx', 'Write C:/work/bot-1/out.md', 'Write C:/Users/me/Documents/x.md'])
    expect(hands.calls).toEqual(['Write C:/work/bot-1/out.md', 'Write C:/Users/me/Documents/x.md'])
    expect(hands.results).toEqual(['Write false'])
  })

  it('sends questions back to ask_person and reports a failed or interrupted turn', async () => {
    const hands = native(async () => ({ behavior: 'allow' }))
    let question: unknown
    const failed = await runCodexNative(job(hands), spec(fakeServer(async (server) => {
      question = await server.request('item/tool/requestUserInput', { itemId: 'q1' }).catch((error: Error) => error.message)
      server.notify(...completed({ id: 'm1', type: 'agentMessage', text: 'partial' }))
      server.notify('turn/completed', { turn: { status: 'failed', error: { message: 'usage limit' } } })
    })))
    expect(question).toBe('Ask with ask_person instead.')
    expect(failed).toEqual({ answer: 'partial', error: 'usage limit', errorKind: 'quota' })
  })

  it('ends a canceled turn', async () => {
    const hands = native(async () => ({ behavior: 'allow' }))
    const abort = new AbortController()
    const pending = runCodexNative({ ...job(hands), signal: abort.signal }, spec(fakeServer(async () => {})))
    abort.abort()
    expect((await pending).error).toBe('canceled')
  })

  it('falls back to Openus tools instead of using approval that can bypass the sandbox', async () => {
    const sent: { method: string; params: Data }[] = []
    const decide = vi.fn(async () => ({ behavior: 'allow' as const }))
    const hands = native(decide)
    hands.mode = 'each'
    const result = await runCodexNative(job(hands), spec(fakeServer(async () => {}, sent)))
    expect(result.commandsDenied).toBe(true)
    expect(result.error).toContain('native commands are disabled')
    expect(sent).toEqual([])
    expect(decide).not.toHaveBeenCalled()
  })

  it('keeps the shell and file edits on and everything else that acts on its own off', () => {
    expect(RUNTIME_TOOLS_OFF).toContain('features.shell_tool=false')
    expect(NATIVE_TOOLS_OFF).not.toContain('features.shell_tool=false')
    expect(NATIVE_TOOLS_OFF).not.toContain('features.unified_exec=false')
    expect(NATIVE_TOOLS_OFF).not.toContain('include_apply_patch_tool=false')
    for (const kept of ['features.browser_use=false', 'features.computer_use=false', 'features.hooks=false', 'features.view_image=false', 'web_search="disabled"']) expect(NATIVE_TOOLS_OFF).toContain(kept)
  })
})

describe('a bot keeps its ChatGPT runtime between turns', () => {
  it('ignores late replies from a previous turn and opens a fresh process for another account', async () => {
    let turns = 0, processes = 0
    const rpc: CodexRpcFactory = (options, notify, request, ended) => {
      processes++
      return fakeServer(async server => {
        if (++turns === 2) {
          server.notify('item/completed', { turnId: 'u1', item: { id: 'old', type: 'agentMessage', text: 'stale' } })
          server.notify('turn/completed', { turnId: 'u1', turn: { status: 'completed' } })
        }
        server.notify(...completed({ id: 'new', type: 'agentMessage', text: `answer ${turns}` }))
        server.notify('turn/completed', { turn: { status: 'completed' } })
      })(options, notify, request, ended)
    }
    const base = { ...job(native(async () => ({ behavior: 'allow' }))), sessionKey: 'late-turns' }
    try {
      expect((await runCodexNative(base, spec(rpc))).answer).toBe('answer 1')
      expect((await runCodexNative(base, spec(rpc))).answer).toBe('answer 2')
      expect(processes).toBe(1)
      await runCodexNative(base, { ...spec(rpc), env: { CODEX_HOME: 'another-profile' } })
      expect(processes).toBe(2)
    } finally { closeCodexSessions() }
  })
  it('reuses the process and thread, sends the conversation so far only once, and opens anew when the rules change', async () => {
    const sent: { method: string; params: Data }[] = []
    let processes = 0
    const rpc: CodexRpcFactory = (options, notify, request, ended) => {
      processes++
      const answer = `answer from process ${processes}`
      return fakeServer(async (server) => {
        server.notify(...completed({ id: 'm1', type: 'agentMessage', text: answer }))
        server.notify('turn/completed', { turn: { status: 'completed' } })
      }, sent)(options, notify, request, ended)
    }
    const hands = native(async () => ({ behavior: 'allow' }))
    const base = { ...job(hands), sessionKey: 'bot-7', opening: 'Earlier: hello' }
    try {
      expect((await runCodexNative(base, spec(rpc))).answer).toBe('answer from process 1')
      expect((await runCodexNative({ ...base, prompt: 'Next' }, spec(rpc))).answer).toBe('answer from process 1')
      expect(processes).toBe(1)
      expect(sent.filter(one => one.method === 'thread/start')).toHaveLength(1)
      expect(sent.filter(one => one.method === 'turn/start').map(one => (one.params['input'] as { text: string }[])[0]!.text)).toEqual(['Earlier: hello\n\nSum the column', 'Next'])
      expect((await runCodexNative({ ...base, prompt: 'Again' }, { ...spec(rpc), instructions: 'other rules' })).answer).toBe('answer from process 2')
      expect(processes).toBe(2)
      await runCodexNative(job(hands), spec(rpc))
      await runCodexNative(job(hands), spec(rpc))
      expect(processes).toBe(4)
    } finally { closeCodexSessions() }
  })
})

describe('a spare ChatGPT session for the next bot', () => {
  it('closes an expired spare before replacing it', async () => {
    const shutdown = vi.fn(async () => undefined)
    const rpc: CodexRpcFactory = (options, notify, request, ended) => ({ ...fakeServer(async () => undefined)(options, notify, request, ended), shutdown })
    const hands = { ...native(async () => ({ behavior: 'allow' })), cwd: 'C:/work/spare-old' }
    try {
      await warmCodexSession(spec(rpc), hands)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61 * 60_000)
      await warmCodexSession(spec(rpc), { ...hands, cwd: 'C:/work/spare-new' })
      expect(shutdown).toHaveBeenCalledOnce()
      expect(claimCodexWorkFolder('next', 'C:/work/next')).toBe('C:/work/spare-new')
    } finally { closeCodexSessions(); vi.restoreAllMocks() }
  })

  it('is opened ahead in a folder of its own, and the bot that takes the folder takes the session', async () => {
    const sent: { method: string; params: Data }[] = []
    let processes = 0
    const rpc: CodexRpcFactory = (options, notify, request, ended) => {
      processes++
      return fakeServer(async (server) => {
        server.notify(...completed({ id: 'm1', type: 'agentMessage', text: 'warm answer' }))
        server.notify('turn/completed', { turn: { status: 'completed' } })
      }, sent)(options, notify, request, ended)
    }
    const hands = native(async () => ({ behavior: 'allow' }))
    hands.cwd = 'C:/work/spare-1'
    try {
      await warmCodexSession(spec(rpc), hands)
      expect(processes).toBe(1)
      expect(sent.map(one => one.method)).toEqual(['thread/start'])
      expect(claimCodexWorkFolder('bot-9', 'C:/work/bot-9')).toBe('C:/work/spare-1')
      expect(claimCodexWorkFolder('bot-9', 'C:/work/bot-9')).toBe('C:/work/spare-1')
      expect(claimCodexWorkFolder('bot-10', 'C:/work/bot-10')).toBe('C:/work/bot-10')
      expect(claimCodexWorkFolder('bot-9', 'C:/other-vault/bot-9')).toBe('C:/other-vault/bot-9')
      const result = await runCodexNative({ ...job(hands), sessionKey: 'bot-9', opening: 'Earlier: hi' }, spec(rpc))
      expect(result.answer).toBe('warm answer')
      expect(processes).toBe(1)
      expect(sent.filter(one => one.method === 'thread/start')).toHaveLength(1)
      expect((sent.find(one => one.method === 'turn/start')!.params['input'] as { text: string }[])[0]!.text).toBe('Earlier: hi\n\nSum the column')
      expect(claimCodexWorkFolder('bot-10', 'C:/work/bot-10')).toBe('C:/work/bot-10')
    } finally { closeCodexSessions() }
    expect(claimCodexWorkFolder('bot-9', 'C:/work/bot-9')).toBe('C:/work/bot-9')
  })
})

describe('a bot that takes a spare still starting', () => {
  it('keeps an opening spare owned during shutdown and never starts a turn after it closes', async () => {
    const sent: { method: string; params: Data }[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const shutdown = vi.fn(async () => undefined)
    const rpc: CodexRpcFactory = (options, notify, request, ended) => {
      const inner = fakeServer(async () => undefined, sent)(options, notify, request, ended)
      return { ...inner, shutdown, send: async (method, params) => { if (method === 'thread/start') await gate; return inner.send(method, params) } }
    }
    const hands = { ...native(async () => ({ behavior: 'allow' })), cwd: 'C:/work/spare-stop' }
    try {
      const warming = warmCodexSession(spec(rpc), hands)
      const turn = runCodexNative({ ...job(hands), sessionKey: 'stopping' }, spec(rpc))
      closeCodexSessions()
      expect(shutdown).toHaveBeenCalledOnce()
      release(); await warming
      expect((await turn).error).toContain('closed')
      expect(sent.some(one => one.method === 'turn/start')).toBe(false)
    } finally { release(); closeCodexSessions() }
  })

  it('waits for the thread to start rather than sending its turn to a thread that has none', async () => {
    const sent: { method: string; params: Data }[] = []
    let processes = 0, releaseStart: () => void = () => undefined
    const started = new Promise<void>(resolve => { releaseStart = resolve })
    const rpc: CodexRpcFactory = (options, notify, request, ended) => {
      processes++
      const inner = fakeServer(async (server) => {
        server.notify(...completed({ id: 'm1', type: 'agentMessage', text: 'warm answer' }))
        server.notify('turn/completed', { turn: { status: 'completed' } })
      }, sent)(options, notify, request, ended)
      return { ...inner, send: async (method, params) => { if (method !== 'thread/start') return inner.send(method, params); sent.push({ method, params }); await started; return { thread: { id: 't1' } } } }
    }
    const hands = native(async () => ({ behavior: 'allow' }))
    hands.cwd = 'C:/work/spare-2'
    try {
      const warming = warmCodexSession(spec(rpc), hands)
      expect(claimCodexWorkFolder('bot-11', 'C:/work/bot-11')).toBe('C:/work/spare-2')
      const turn = runCodexNative({ ...job(hands), sessionKey: 'bot-11' }, spec(rpc))
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(sent.map(one => one.method)).toEqual(['thread/start'])
      releaseStart()
      await warming
      const result = await turn
      expect(result.answer).toBe('warm answer')
      expect(processes).toBe(1)
      expect(sent.map(one => one.method)).toEqual(['thread/start', 'turn/start'])
    } finally { closeCodexSessions() }
  })
})

it('keeps one Codex thread beyond forty turns', async () => {
  const sent: { method: string; params: Data }[] = []
  const rpc = fakeServer(async server => {
    server.notify(...completed({ id: 'answer', type: 'agentMessage', text: 'ok' }))
    server.notify('turn/completed', { turn: { status: 'completed' } })
  }, sent)
  const hands = native(async () => ({ behavior: 'allow' }))
  try {
    for (let i = 0; i < 42; i++) await runCodexNative({ ...job(hands), sessionKey: 'long', prompt: `Turn ${i}` }, spec(rpc))
    expect(sent.filter(call => call.method === 'thread/start')).toHaveLength(1)
  } finally { closeCodexSessions() }
})

it('keeps Codex approval pending beyond two minutes and cancels an unresponsive decision on Stop', async () => {
  vi.useFakeTimers()
  try {
    const abort = new AbortController()
    let decisionSignal: AbortSignal | undefined
    const hands = native(async (_name, _input, signal) => { decisionSignal = signal; return new Promise(() => {}) })
    const answers: unknown[] = []
    const pending = runCodexNative({ ...job(hands), signal: abort.signal }, spec(fakeServer(async server => {
      answers.push(await server.request('item/commandExecution/requestApproval', { itemId: 'pending', kind: 'command', command: 'python report.py' }))
    })))
    await vi.advanceTimersByTimeAsync(180_000)
    expect(decisionSignal).toBeDefined()
    expect(decisionSignal?.aborted).toBe(false)
    expect(answers).toEqual([])
    abort.abort()
    await vi.advanceTimersByTimeAsync(0)
    await pending
    expect(decisionSignal?.aborted).toBe(true)
    expect(answers).toEqual([{ decision: 'decline' }])
  } finally { closeCodexSessions(); vi.useRealTimers() }
})


it('assigns three warmed sessions to different conversations and reuses them for verification', async () => {
  const sent: { method: string; params: Data }[] = []
  const rpc = fakeServer(async server => {
    server.notify(...completed({ id: 'answer', type: 'agentMessage', text: 'Observed' }))
    server.notify('turn/completed', { turn: { status: 'completed' } })
  }, sent)
  try {
    for (let i = 0; i < 3; i++) await warmCodexSession(spec(rpc), { ...native(async () => ({ behavior: 'allow' })), cwd: `C:/work/spare-${i}` })
    const folders = [0, 1, 2].map(i => claimCodexWorkFolder(`pool-${i}`, `C:/work/bot-${i}`))
    expect(new Set(folders).size).toBe(3)
    for (let i = 0; i < 3; i++) {
      const hands = { ...native(async () => ({ behavior: 'allow' })), cwd: folders[i]! }
      const work = { ...job(hands), sessionKey: `pool-${i}` }
      await runCodexNative(work, spec(rpc))
      await runCodexNative({ ...work, prompt: 'Verify the result', tools: [{ name: 'report_result_check', description: 'Check', argsSchema: {}, run: async () => 'Verified' }] }, spec(rpc))
    }
    expect(sent.filter(call => call.method === 'thread/start')).toHaveLength(3)
    expect(sent.filter(call => call.method === 'turn/start')).toHaveLength(6)
  } finally { closeCodexSessions() }
})

it('budgets fresh tokens across cached notifications and reused turns', async () => {
  const onUsage = vi.fn()
  let total = 0
  const rpc = fakeServer(async server => {
    for (const stale of [total - 10, -1, NaN]) server.notify('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: stale } } })
    total += 60
    server.notify('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: total + 1000, cachedInputTokens: 1000 } } })
    server.notify('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: total + 1000, cachedInputTokens: 1000 } } })
    server.notify('turn/completed', { turn: { status: 'completed' } })
  })
  const request = { ...job(native(async () => ({ behavior: 'allow' }))), sessionKey: 'token-budget', onUsage }
  try {
    await runCodexNative(request, spec(rpc))
    await runCodexNative(request, spec(rpc))
    expect(onUsage.mock.calls).toEqual([[60], [60]])
  } finally { closeCodexSessions() }
})

it('reuses a directly opened session after spare warming without changing its work folder', async () => {
  closeCodexSessions()
  const sent: { method: string; params: Data }[] = []
  const rpc = fakeServer(async server => { server.notify('turn/completed', { turn: { status: 'completed' } }) }, sent)
  const hands = native(async () => ({ behavior: 'allow' }))
  const first = claimCodexWorkFolder('direct', hands.cwd)
  await runCodexNative({ ...job({ ...hands, cwd: first }), sessionKey: 'direct' }, spec(rpc))
  await warmCodexSession(spec(rpc), { ...hands, cwd: 'C:/work/spare-after-direct' })
  const second = claimCodexWorkFolder('direct', hands.cwd)
  expect(second).toBe(first)
  await runCodexNative({ ...job({ ...hands, cwd: second }), sessionKey: 'direct' }, spec(rpc))
  expect(sent.filter(call => call.method === 'thread/start')).toHaveLength(2)
  closeCodexSessions()
})

describe('a ChatGPT turn with only Openus tools keeps its runtime open', () => {
  type Proc = { id: number; sent: { method: string; params: Data }[]; shutdown: ReturnType<typeof vi.fn>; crash(error: Error): void }
  function kept(reply: (turn: { proc: Proc; words: string; notify(method: string, params: Data): void }) => void | Promise<void>) {
    const procs: Proc[] = []
    const rpc: CodexRpcFactory = (_options, notify, _request, ended) => {
      const proc: Proc = { id: procs.length + 1, sent: [], shutdown: vi.fn(async () => {}), crash: ended }
      procs.push(proc)
      let turns = 0
      const threadId = `thread-${proc.id}`
      return {
        initialize: async () => {},
        shutdown: proc.shutdown,
        send: async (method, params) => {
          proc.sent.push({ method, params })
          if (method === 'thread/start') return { thread: { id: threadId } }
          if (method === 'turn/start') {
            const turnId = `turn-${proc.id}-${++turns}`
            const words = String((params['input'] as Data[])[0]!['text'])
            setTimeout(() => void reply({ proc, words, notify: (m, p) => notify(m, { threadId, turnId, ...p }) }), 0)
            return { turn: { id: turnId } }
          }
          return {}
        },
      }
    }
    return { rpc, procs, all: () => procs.flatMap(proc => proc.sent) }
  }
  const answers = (text: string) => ({ notify }: { notify(method: string, params: Data): void }) => {
    notify('item/agentMessage/delta', { delta: text })
    notify(...completed({ id: 'm', type: 'agentMessage', text }))
    notify('turn/completed', { turn: { status: 'completed' } })
  }
  const plain = (key: string | undefined, prompt: string, extra: Partial<ToolSessionJob> = {}): ToolSessionJob => ({ workdir: 'C:/vault' as ToolSessionJob['workdir'], system: 'rules', prompt, tools: [], maxCalls: 10, opening: 'Earlier: the ferry leaves at nine', ...(key ? { sessionKey: key } : {}), ...extra })
  const rules = (rpc: CodexRpcFactory, instructions = 'harbor rules') => ({ rpc, env: {}, config: ['features.apps=false'], instructions, model: 'picked', serve: () => {} })

  it('runs one process and one thread per key, sends the conversation only with the first turn, and never shares a thread between keys', async () => {
    const server = kept(answers('Pier 3.'))
    try {
      expect(await runCodexNative(plain('ferry', 'Which pier?'), rules(server.rpc))).toEqual({ answer: 'Pier 3.' })
      expect(await runCodexNative(plain('ferry', 'And on Sunday?'), rules(server.rpc))).toEqual({ answer: 'Pier 3.' })
      expect(server.procs).toHaveLength(1)
      const first = server.procs[0]!.sent
      expect(first.filter(one => one.method === 'thread/start')).toHaveLength(1)
      expect(first.filter(one => one.method === 'turn/start').map(one => (one.params['input'] as { text: string }[])[0]!.text)).toEqual(['harbor rules\n\nEarlier: the ferry leaves at nine\n\nWhich pier?', 'And on Sunday?'])
      await runCodexNative(plain('warehouse', 'Where is the key?'), rules(server.rpc, 'warehouse rules'))
      expect(server.procs).toHaveLength(2)
      expect(server.procs.map(proc => (proc.sent.find(one => one.method === 'turn/start')!.params['input'] as { text: string }[])[0]!.text.split('\n\n')[0])).toEqual(['harbor rules', 'warehouse rules'])
    } finally { closeCodexSessions() }
  })

  it('replaces the runtime\'s coding base prompt with the short app base, gives the rules as the head of the thread\'s first message and stays read-only, where the native path keeps developer instructions', async () => {
    const server = kept(answers('ok'))
    try {
      await runCodexNative(plain('lighthouse', 'Hours?', { effort: 'medium' }), rules(server.rpc))
      const thread = server.all().find(one => one.method === 'thread/start')!.params, turn = server.all().find(one => one.method === 'turn/start')!.params
      expect(thread).toEqual({ cwd: 'C:/vault', approvalPolicy: 'never', sandbox: 'read-only', baseInstructions: SESSION_BASE, ephemeral: true, model: 'picked' })
      expect((turn['input'] as { text: string }[])[0]!.text).toBe('harbor rules\n\nEarlier: the ferry leaves at nine\n\nHours?')
      expect(turn).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' }, effort: 'medium' })
      const own = kept(answers('ok'))
      await runCodexNative(job(native(async () => ({ behavior: 'allow' }))), spec(own.rpc))
      const nativeThread = own.all().find(one => one.method === 'thread/start')!.params
      expect(nativeThread['developerInstructions']).toBe('rules')
      expect(nativeThread).not.toHaveProperty('baseInstructions')
    } finally { closeCodexSessions() }
  })

  it('streams text as it comes and starts a new draft when a tool call follows text', async () => {
    const order: string[] = []
    const server = kept(async ({ notify }) => {
      notify('item/agentMessage/delta', { delta: 'Looking up the tide.' })
      await new Promise(resolve => setTimeout(resolve, 5))
      order.push('before-tool')
      notify('item/started', { item: { id: 'c', type: 'mcpToolCall', tool: 'search_web' } })
      notify('item/agentMessage/delta', { delta: 'High tide at 6.' })
      notify(...completed({ id: 'm', type: 'agentMessage', text: 'High tide at 6.' }))
      notify('turn/completed', { turn: { status: 'completed' } })
    })
    try {
      const result = await runCodexNative(plain('tide', 'Tide?', { onToken: text => order.push(`token ${text}`), onReset: tool => order.push(`reset ${tool}`) }), rules(server.rpc))
      expect(result).toEqual({ answer: 'High tide at 6.' })
      expect(order).toEqual(['token Looking up the tide.', 'before-tool', 'reset search_web', 'token High tide at 6.'])
    } finally { closeCodexSessions() }
  })

  it('keeps commentary messages out of the answer: they end a draft like a tool call does, and a turn that ends on commentary hands it back as a note with no answer', async () => {
    const order: string[] = []
    const say = (notify: (method: string, params: Data) => void, id: string, words: string, phase: string) => {
      notify('item/started', { item: { id, type: 'agentMessage', phase } })
      notify('item/agentMessage/delta', { delta: words })
      notify(...completed({ id, type: 'agentMessage', text: words, phase }))
    }
    const server = kept(async ({ notify, words }) => {
      say(notify, 'c1', 'Checking the bakery list first.', 'commentary')
      notify('item/started', { item: { id: 't', type: 'mcpToolCall', tool: 'open_page' } })
      notify(...completed({ id: 't', type: 'mcpToolCall' }))
      say(notify, 'c2', 'Two of three shops found, writing it up.', 'commentary')
      if (words.includes('rye')) say(notify, 'f', '| shop | rye |\n| --- | --- |\n| Mill | yes |', 'final_answer')
      notify('turn/completed', { turn: { status: 'completed' } })
    })
    try {
      const done = await runCodexNative(plain('bakery', 'Who sells rye?', { onToken: text => order.push(`token ${text}`), onReset: tool => order.push(`reset ${tool ?? ''}`) }), rules(server.rpc))
      expect(done).toEqual({ answer: '| shop | rye |\n| --- | --- |\n| Mill | yes |' })
      expect(order).toEqual(['token Checking the bakery list first.', 'reset ', 'reset open_page', 'token Two of three shops found, writing it up.', 'reset ', 'token | shop | rye |\n| --- | --- |\n| Mill | yes |'])
      expect(await runCodexNative(plain('bakery', 'And spelt?'), rules(server.rpc))).toEqual({ answer: '', note: 'Two of three shops found, writing it up.' })
    } finally { closeCodexSessions() }
  })

  it('declines every approval the runtime asks for', async () => {
    const replies: unknown[] = []
    const server = kept(async ({ notify }) => {
      replies.push(await requestOf(notify))
      notify('turn/completed', { turn: { status: 'completed' } })
    })
    let requestOf: (notify: unknown) => Promise<unknown> = async () => undefined
    const rpc: CodexRpcFactory = (options, notify, request, ended) => {
      requestOf = async () => Promise.all([
        request('item/commandExecution/requestApproval', { threadId: 'thread-1', kind: 'command', command: 'rm -rf x' }),
        request('item/fileChange/requestApproval', { threadId: 'thread-1', itemId: 'f' }),
      ])
      return server.rpc(options, notify, request, ended)
    }
    try {
      await runCodexNative(plain('gate', 'Delete it'), rules(rpc))
      expect(replies).toEqual([[{ decision: 'decline' }, { decision: 'decline' }]])
    } finally { closeCodexSessions() }
  })

  it('opens a fresh runtime after an idle exit and sends the rules and the conversation again', async () => {
    const server = kept(answers('Gate 4.'))
    try {
      await runCodexNative(plain('bus', 'Which gate?'), rules(server.rpc))
      server.procs[0]!.crash(new Error('runtime exited'))
      expect(await runCodexNative(plain('bus', 'Still gate 4?'), rules(server.rpc))).toEqual({ answer: 'Gate 4.' })
      expect(server.procs).toHaveLength(2)
      expect((server.procs[1]!.sent.find(one => one.method === 'turn/start')!.params['input'] as { text: string }[])[0]!.text).toBe('harbor rules\n\nEarlier: the ferry leaves at nine\n\nStill gate 4?')
    } finally { closeCodexSessions() }
  })

  it('sends a turn once more on a fresh runtime when it died before any word or tool, and never after a word was shown or a tool ran', async () => {
    const before = kept(({ proc, notify }) => {
      if (proc.id === 1) { setTimeout(() => proc.crash(new Error('runtime exited')), 0); return }
      answers('The ferry leaves at nine.')({ notify })
    })
    const resets: (string | undefined)[] = []
    try {
      expect(await runCodexNative(plain('ferry', 'When?', { onReset: tool => resets.push(tool) }), rules(before.rpc))).toEqual({ answer: 'The ferry leaves at nine.' })
      expect(before.procs).toHaveLength(2)
      expect(resets).toEqual([])
      const spoken = kept(({ proc, notify }) => { notify('item/agentMessage/delta', { delta: 'The ferry' }); setTimeout(() => proc.crash(new Error('runtime exited')), 0) })
      expect(await runCodexNative(plain('dock', 'Which dock?'), rules(spoken.rpc))).toEqual({ answer: '', error: 'runtime exited' })
      expect(spoken.procs).toHaveLength(1)
      const after = kept(({ proc, notify }) => {
        notify('item/started', { item: { id: 'c', type: 'mcpToolCall', tool: 'file_write' } })
        setTimeout(() => proc.crash(new Error('runtime exited')), 0)
      })
      expect(await runCodexNative(plain('notes', 'Save it'), rules(after.rpc))).toEqual({ answer: '', error: 'runtime exited' })
      expect(after.procs).toHaveLength(1)
    } finally { closeCodexSessions() }
  })

  it('stops a turn: interrupts it, resolves canceled, delivers nothing after and keeps the runtime and thread for the next turn', async () => {
    let late: (() => void) | undefined
    const server = kept(({ words, notify }) => { if (words.includes('Long job')) late = () => answers('too late')({ notify }); else answers('next')({ notify }) })
    const stop = new AbortController()
    const tokens: string[] = []
    try {
      const pending = runCodexNative(plain('stop', 'Long job', { signal: stop.signal, onToken: text => tokens.push(text) }), rules(server.rpc))
      await new Promise(resolve => setTimeout(resolve, 5))
      stop.abort()
      expect(await pending).toEqual({ answer: '', error: 'canceled' })
      expect(server.all().filter(one => one.method === 'turn/interrupt')).toHaveLength(1)
      const next = runCodexNative(plain('stop', 'Next'), rules(server.rpc))
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(server.procs[0]!.sent.filter(one => one.method === 'turn/start')).toHaveLength(1)
      late?.()
      expect(await next).toEqual({ answer: 'next' })
      expect(tokens).toEqual([])
      expect(server.procs).toHaveLength(1)
      expect(server.procs[0]!.shutdown).not.toHaveBeenCalled()
      expect(server.procs[0]!.sent.filter(one => one.method === 'thread/start')).toHaveLength(1)
    } finally { closeCodexSessions() }
  })

  it('a stopped turn whose runtime is held while its commands end keeps the runtime when it reports the end right after, however long the ending took', async () => {
    let report: (() => void) | undefined
    const server = kept(({ words, notify }) => { if (words.includes('Long job')) report = () => notify('turn/completed', { turn: { status: 'interrupted' } }); else answers('next')({ notify }) })
    const killed = vi.fn()
    const rpc: CodexRpcFactory = (...args) => ({ ...server.rpc(...args), endCommands: async () => { await new Promise(go => setTimeout(go, TURN_SETTLE_MS * 3)); setTimeout(() => report?.(), 10); return true }, kill: killed })
    const stop = new AbortController()
    try {
      const pending = runCodexNative(plain('held', 'Long job', { signal: stop.signal }), rules(rpc))
      await new Promise(resolve => setTimeout(resolve, 5))
      stop.abort()
      expect(await pending).toEqual({ answer: '', error: 'canceled' })
      expect(await runCodexNative(plain('held', 'Next'), rules(rpc))).toEqual({ answer: 'next' })
      expect(killed).not.toHaveBeenCalled()
      expect(server.procs).toHaveLength(1)
      expect(server.procs[0]!.shutdown).not.toHaveBeenCalled()
    } finally { closeCodexSessions() }
  })

  it('a tool call the stopped turn makes while the next turn waits for it to end runs nothing, and the next turn then reaches only its own tools', async () => {
    const tools = await startToolServer([])
    const call = async (name: string): Promise<{ isError?: boolean; content: { text: string }[] }> => (await (await fetch(tools.url, { method: 'POST', headers: { Authorization: `Bearer ${tools.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }) })).json()).result
    const counted = vi.fn(async () => 'twelve crates'), recount = vi.fn(async () => 'nine crates'), order = vi.fn(async () => 'ordered')
    let settle: (() => Promise<void>) | undefined
    const said: string[] = []
    const server = kept(async ({ words, notify }) => {
      if (words.includes('창고 재고')) { settle = async () => { said.push(...(await Promise.all([call('count_crates'), call('order_pallets')])).map(one => one.content[0]!.text)); notify('turn/completed', { turn: { status: 'interrupted' } }) }; return }
      said.push((await call('count_crates')).content[0]!.text)
      answers('다 셌어요')({ notify })
    })
    const stop = new AbortController()
    try {
      const pending = runCodexNative(plain('depot', '창고 재고 세어줘', { signal: stop.signal, tools: [{ name: 'count_crates', description: 'fixture', argsSchema: {}, run: counted }] }), { ...rules(server.rpc), serve: tools.serve })
      await new Promise(resolve => setTimeout(resolve, 5))
      stop.abort()
      expect(await pending).toEqual({ answer: '', error: 'canceled' })
      const nextTools = [{ name: 'count_crates', description: 'fixture', argsSchema: {}, run: recount }, { name: 'order_pallets', description: 'fixture', argsSchema: {}, run: order }]
      tools.setTools(nextTools)
      const next = runCodexNative(plain('depot', '팔레트 주문 넣어줘', { tools: nextTools }), { ...rules(server.rpc), serve: tools.serve })
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(server.procs[0]!.sent.filter(one => one.method === 'turn/start')).toHaveLength(1)
      await settle!()
      expect(recount).not.toHaveBeenCalled()
      expect(order).not.toHaveBeenCalled()
      expect(counted).not.toHaveBeenCalled()
      expect(await next).toEqual({ answer: '다 셌어요' })
      expect(recount).toHaveBeenCalledOnce()
      expect(said).toEqual(['Unknown tool: count_crates', 'Unknown tool: order_pallets', 'nine crates'])
      expect(server.procs).toHaveLength(1)
    } finally { closeCodexSessions(); await tools.close() }
  })

  it('a stopped turn whose end never comes shuts its runtime down, and the next turn opens a fresh one', async () => {
    const server = kept(({ words, notify }) => { if (!words.includes('Long job')) answers('next')({ notify }) })
    const stop = new AbortController()
    try {
      const pending = runCodexNative(plain('stuck', 'Long job', { signal: stop.signal }), rules(server.rpc))
      await new Promise(resolve => setTimeout(resolve, 5))
      stop.abort()
      expect(await pending).toEqual({ answer: '', error: 'canceled' })
      expect(await runCodexNative(plain('stuck', 'Next'), rules(server.rpc))).toEqual({ answer: 'next' })
      expect(server.procs[0]!.shutdown).toHaveBeenCalled()
      expect(server.procs).toHaveLength(2)
    } finally { closeCodexSessions() }
  })

  it('takes a ready spare with no rules in it, then gives it its own rules and thread', async () => {
    const server = kept(answers('Shelf B.'))
    try {
      const spare = openCodexSpare({ rpc: server.rpc, env: {}, config: ['features.apps=false'], serve: () => {} }, 'C:/vault')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(server.procs[0]!.sent).toEqual([])
      expect(await runCodexNative(plain('shelf', 'Which shelf?'), rules(server.rpc), spare)).toEqual({ answer: 'Shelf B.' })
      expect(server.procs).toHaveLength(1)
      expect(server.procs[0]!.sent.find(one => one.method === 'thread/start')!.params['baseInstructions']).toBe(SESSION_BASE)
      expect((server.procs[0]!.sent.find(one => one.method === 'turn/start')!.params['input'] as { text: string }[])[0]!.text.startsWith('harbor rules\n\n')).toBe(true)
      await runCodexNative(plain('shelf', 'And the ladder?'), rules(server.rpc))
      expect(server.procs).toHaveLength(1)
      const stale = openCodexSpare({ rpc: server.rpc, env: {}, config: [], serve: () => {} }, 'C:/vault')
      stale.close()
      await runCodexNative(plain('dock', 'Dock?'), rules(server.rpc), stale)
      expect(server.procs).toHaveLength(3)
      expect(server.procs[1]!.sent).toEqual([])
    } finally { closeCodexSessions() }
  })

  it('logs when the first words came and whether the runtime was already open', async () => {
    const log = vi.spyOn(await import('../src/main/flog.js'), 'flog').mockImplementation(() => {})
    const server = kept(answers('Noon.'))
    try {
      await runCodexNative(plain('clock', 'When?'), rules(server.rpc))
      await runCodexNative(plain('clock', 'Again?'), rules(server.rpc))
      expect(server.procs).toHaveLength(1)
      const lines = log.mock.calls.filter(([tag]) => tag === 'engine-turn-latency').map(([, detail]) => String(detail))
      expect(lines.map(line => /reused=(\w+)/.exec(line)![1])).toEqual(['false', 'true'])
      expect(lines.every(line => /first_token_ms=\d+/.test(line))).toBe(true)
    } finally { log.mockRestore(); closeCodexSessions() }
  })
})
