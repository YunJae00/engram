import { readdir } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { detectLoop, parsePendingCall, pickTools, runAgentLoop, type AgentTool } from '../src/agent-loop.js'
import { carriedSteps } from '../src/agent-prompt.js'
import { botTools } from '../src/bot-tools.js'
import { ALWAYS_ON_MENU, stepPrompt } from '../src/agent-prompt.js'
import { installSkill, skillCandidates } from '../src/skills.js'
import { listCards } from '../src/cards.js'
import { createNote } from '../src/notes.js'
import { addRoutine, listRoutines } from '../src/routine.js'
import { MockEngine } from '../src/engine/mock.js'
import { collectResult, engineCwd } from '../src/engine/types.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const CTX = { task: 'the task as the person wrote it' }

function tool(name: string, run?: AgentTool['run']): AgentTool & { calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = []
  return {
    name,
    description: `${name} does its thing`,
    argsSchema: { type: 'object' },
    calls,
    run:
      run ??
      (async (args) => {
        calls.push(args)
        return `observation from ${name}`
      }),
  }
}

async function deps(prefix: string, tools: AgentTool[], engine: MockEngine) {
  const paths = await initVault(await tmpVaultRoot(prefix), { git: false })
  return { paths, deps: { engine, workdir: engineCwd(paths), tools } }
}

describe('runAgentLoop — dispatch', () => {
  it('runs a tool the model names that is available but left out of the bounded menu', async () => {
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => (++call === 1 ? '{"tool": "note_preference", "args": {"line": "Invoices go out on the 3rd"}}' : '{"tool": "answer", "args": {"text": "Noted."}}'),
      'BOT-ANSWER': 'unused',
    })
    const crowd = ['list_apps', 'open_app', 'list_windows', 'app_read', 'app_text', 'read_desktop', 'look_desktop', 'desktop_action'].map((name) => tool(name))
    const kept = tool('note_preference')
    const { deps: d } = await deps('loop-off-menu', [...crowd, kept], engine)
    expect(pickTools([...crowd, kept], []).map((one) => one.name)).not.toContain('note_preference')
    const result = await runAgentLoop(d, 'billing day changed')
    expect(kept.calls).toEqual([{ line: 'Invoices go out on the 3rd' }])
    expect(result.fellBack).toBe(false)
    expect(result.answer).toBe('Noted.')
  })

  it('runs the chosen tool, feeds the observation back, and returns the answer', async () => {
    const search = tool('search_memory')
    const prompts: string[] = []
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        call++
        return call === 1
          ? '{"tool": "search_memory", "args": {"query": "deploy decisions"}}'
          : '{"tool": "answer", "args": {"text": "We deploy on Fridays."}}'
      },
    })
    const { deps: d } = await deps('loop-dispatch', [search], engine)
    const lines: string[] = []
    const result = await runAgentLoop(d, 'what did we decide about deploys?', {
      persona: { who: 'You are Deploy keeper.', rule: '' },
      onStep: (line) => lines.push(line),
    })
    expect(result.answer).toBe('We deploy on Fridays.')
    expect(result.fellBack).toBe(false)
    expect(result.stopped).toBeUndefined()
    expect(search.calls).toEqual([{ query: 'deploy decisions' }])
    expect(result.steps).toEqual([
      { tool: 'search_memory', args: { query: 'deploy decisions' }, observation: 'observation from search_memory' },
    ])
    expect(lines).toEqual(['search_memory: deploy decisions'])
    expect(prompts[1]).toContain('observation from search_memory')
    expect(prompts[1]).toContain('Deploy keeper')
  })

  it('unguided, the model sees every tool and no seeded refusal', async () => {
    const tools = Array.from({ length: 7 }, (_, i) => tool(`t${i}`))
    const finder = tool('find_procedure', async () => 'NOTHING-TAUGHT')
    const prompts: string[] = []
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        return '{"tool": "answer", "args": {"text": "done"}}'
      },
    })
    const { deps: d } = await deps('loop-open', [...tools, finder], engine)
    const result = await runAgentLoop(d, 'ai 관련 리서치좀 하고싶어', { guided: false })
    expect(result.answer).toBe('done')
    expect(result.steps).toEqual([])
    for (const one of tools) expect(prompts[0]).toContain(`- ${one.name}:`)
    expect(prompts[0]).not.toContain('NOTHING-TAUGHT')
    expect(prompts[0]).not.toContain('Suggested next move')
  })

  it('an answer that asks between two things is the model\'s words as written: no options are read out of it, and nothing is written down for it', async () => {
    const propose = tool('propose_note')
    const engine = new MockEngine({ 'BOT-STEP': () => '{"tool": "answer", "args": {"text": "가마 일정표가 두 개 있어요. 봄 학기 걸로 볼까요, 아니면 여름 학기 걸로 볼까요?"}}' })
    const { deps: d } = await deps('loop-choice', [propose, tool('search_memory')], engine)
    const result = await runAgentLoop(d, '가마 일정 노트로 적어줘', { guided: true })
    expect(result).toMatchObject({ answer: '가마 일정표가 두 개 있어요. 봄 학기 걸로 볼까요, 아니면 여름 학기 걸로 볼까요?', fellBack: false })
    expect(result.options).toBeUndefined()
    expect(result.asked).toBeUndefined()
    expect(propose.calls).toEqual([])
  })

  it('shows the model at most five tools — a longer menu costs accuracy', async () => {
    const tools = Array.from({ length: 7 }, (_, i) => tool(`t${i}`))
    let seen = ''
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        seen = prompt
        return '{"tool": "answer", "args": {"text": "ok"}}'
      },
    })
    const { deps: d } = await deps('loop-menu', tools, engine)
    await runAgentLoop(d, 'anything')
    expect(seen).toContain('- t4:')
    expect(seen).not.toContain('- t5:')
    expect(seen).not.toContain('- t6:')
  })

  it('a failing tool becomes an observation, never a crash', async () => {
    const broken = tool('broken', async () => {
      throw new Error('the page took too long')
    })
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => {
        call++
        return call === 1
          ? '{"tool": "broken", "args": {}}'
          : '{"tool": "answer", "args": {"text": "could not reach it"}}'
      },
    })
    const { deps: d } = await deps('loop-toolfail', [broken], engine)
    const result = await runAgentLoop(d, 'try the thing')
    expect(result.answer).toBe('could not reach it')
    expect(result.steps[0]!.observation).toContain('the page took too long')
  })
})

describe('runAgentLoop — guards (a 2B model WILL wander)', () => {
  it('two broken outputs in a row fall back to a plain answer — no dead ends', async () => {
    const engine = new MockEngine({
      'BOT-STEP': 'I think the best course of action would be to search.',
      'BOT-ANSWER': 'Here is a plain answer instead.',
    })
    const { deps: d } = await deps('loop-fallback', [tool('search_memory')], engine)
    const result = await runAgentLoop(d, 'anything')
    expect(result.fellBack).toBe(true)
    expect(result.answer).toBe('Here is a plain answer instead.')
    expect(result.steps).toEqual([])
  })

  it('the same call twice in a row stops the loop and wraps up with what it has', async () => {
    const search = tool('search_memory')
    const engine = new MockEngine({
      'BOT-STEP': '{"tool": "search_memory", "args": {"query": "same thing"}}',
      'BOT-ANSWER': 'wrapped up',
    })
    const { deps: d } = await deps('loop-repeat', [search], engine)
    const result = await runAgentLoop(d, 'anything')
    expect(result.stopped).toBe('repetition')
    expect(result.answer).toBe('wrapped up')
    expect(search.calls).toHaveLength(1)
  })

  it('bouncing A→B→A→B stops the loop as oscillation', async () => {
    const a = tool('a')
    const b = tool('b')
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => {
        call++
        return call % 2 === 1 ? '{"tool": "a", "args": {"x": 1}}' : '{"tool": "b", "args": {"x": 2}}'
      },
      'BOT-ANSWER': 'settled',
    })
    const { deps: d } = await deps('loop-osc', [a, b], engine)
    const result = await runAgentLoop(d, 'anything')
    expect(result.stopped).toBe('oscillation')
    expect(result.answer).toBe('settled')
  })

  it('the call budget is a hard ceiling, and reaching it still answers', async () => {
    const search = tool('search_memory')
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => {
        call++
        return `{"tool": "search_memory", "args": {"query": "angle ${call}"}}`
      },
      'BOT-ANSWER': 'out of budget, but here is what I found',
    })
    const { deps: d } = await deps('loop-cap', [search], engine)
    const result = await runAgentLoop(d, 'anything', { maxCalls: 3 })
    expect(result.stopped).toBe('calls')
    expect(search.calls).toHaveLength(3)
    expect(result.answer).toBe('out of budget, but here is what I found')
  })
})

describe('a tool that names the next call gets it acted on', () => {
  it('lifts "call X with {...}" out of the transcript into its own line', async () => {
    const finder = tool('find_procedure', async () => 'found "Daily log" (id: rt-1). call run_procedure with {"id": "rt-1", "slots": {}}')
    const runner = tool('run_procedure')
    const prompts: string[] = []
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        call++
        return call === 1
          ? '{"tool": "find_procedure", "args": {"task": "log"}}'
          : '{"tool": "answer", "args": {"text": "done"}}'
      },
    })
    const { deps: d } = await deps('loop-suggest', [finder, runner], engine)
    await runAgentLoop(d, 'post the log')
    expect(prompts[1]).toContain('Suggested next move: call run_procedure with {"id": "rt-1", "slots": {}}')
  })
})

describe('read_note', () => {
  it('forgives a doubled id prefix rather than spending a call on a typo', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-readnote'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Portal notices',
      steps: [{ kind: 'open', url: 'https://portal.example/' }, { kind: 'read' }],
    })
    const read = botTools({ paths, retrieve: async () => [] }).find((t) => t.name === 'read_note')!
    expect(await read.run({ id: `n-${routine.id}` }, CTX)).toContain('Portal notices')
    expect(await read.run({ id: 'n-nope-1' }, CTX)).toContain('no note with id')
  })

  it('runs the procedure the model meant when it doubled the id prefix', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-runproc'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Portal notices',
      steps: [{ kind: 'open', url: 'https://portal.example/' }, { kind: 'read' }],
    })
    const asked: string[] = []
    const run = botTools({
      paths,
      retrieve: async () => [],
      runProcedure: async (id) => {
        asked.push(id)
        return 'the procedure finished'
      },
    }).find((t) => t.name === 'run_procedure')!
    await run.run({ id: `rt-mt-${routine.id.slice(3)}` }, CTX)
    expect(asked).toEqual([routine.id])
  })

  it('refuses a blank filled with the shape of an answer', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-placeholder'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Work log',
      steps: [{ kind: 'open', url: 'https://portal.example/log' }],
    })
    let ran = false
    const run = botTools({
      paths,
      retrieve: async () => [],
      runProcedure: async () => {
        ran = true
        return 'the procedure finished'
      },
    }).find((t) => t.name === 'run_procedure')!
    const said = await run.run({ id: routine.id, slots: { entry: '...' } }, CTX)
    expect(ran).toBe(false)
    expect(said).toContain('the blank is still empty')
  })

  it('points an unfilled blank at the notebook before it points at the person', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-blank'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Work log',
      steps: [{ kind: 'open', url: 'https://portal.example/log' }],
    })
    const run = botTools({
      paths,
      retrieve: async () => [],
      runProcedure: async () =>
        'the procedure stopped: nothing was filled in for entry — look for what belongs there (search_memory)',
    }).find((t) => t.name === 'run_procedure')!
    const said = await run.run({ id: routine.id }, { task: 'the work log for today, filled from the vault' })
    expect(said).toContain(`call run_procedure with {"id": "${routine.id}"`)
    expect(said).toContain('"entry": "<the words you found')
  })
})

describe('the fallback menu does not depend on how the request is worded', () => {
  it('lists every always-on tool on the first step, the same for any wording', async () => {
    const menus: string[] = []
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        menus.push(prompt.slice(prompt.indexOf('Tools:'), prompt.indexOf('Output only JSON')))
        return JSON.stringify({ tool: 'answer', args: { text: 'done' } })
      },
    })
    const supplied = [...['search_memory', 'read_note', 'find_procedure', 'propose_note', 'open_page', 'read_open_page', 'ask_person', 'run_procedure'].map(name => tool(name)), ...ALWAYS_ON_MENU.map(name => tool(name))]
    const { deps: d } = await deps('loop-always-on', supplied, engine)
    for (const ask of ['turn it down a little', '금요일 점검은 한 장으로 해 줘', 'what can you reach on this computer?']) await runAgentLoop(d, ask)
    expect(menus).toHaveLength(3)
    const rows = menus[0]!.split('\n').filter(line => line.startsWith('- ') && !line.startsWith('- answer'))
    for (const name of ALWAYS_ON_MENU) expect(rows.some(row => row === `- ${name}` || row.startsWith(`- ${name}: `))).toBe(true)
    expect(rows.slice(0, 5).every(row => row.includes(': '))).toBe(true)
    expect(rows.slice(5).every(row => /^- [a-z_]+$/.test(row))).toBe(true)
    expect(new Set(menus).size).toBe(1)
  })

  it('runs an always-on tool the model picks by its listed name', async () => {
    const shelf = tool('render_file')
    let step = 0
    const engine = new MockEngine({
      'BOT-STEP': () => JSON.stringify(step++ === 0 ? { tool: 'render_file', args: { name: 'plants.pdf' } } : { tool: 'answer', args: { text: 'made it' } }),
    })
    const supplied = [...['search_memory', 'read_note', 'find_procedure', 'propose_note', 'open_page', 'read_open_page'].map(name => tool(name)), shelf]
    const { deps: d } = await deps('loop-always-on-run', supplied, engine)
    const result = await runAgentLoop(d, 'a one-page sheet of the balcony plants and when each needs water')
    expect(shelf.calls).toEqual([{ name: 'plants.pdf' }])
    expect(result.answer).toBe('made it')
  })
})

describe('pickTools — which five the model is shown', () => {

  it('sets writing aside while a procedure waits one field short', () => {
    const steps = [
      { tool: 'run_procedure', args: {}, observation: 'the blank is still empty: nothing was filled in for entry' },
    ]
    const shown = pickTools(all(), steps).map((t) => t.name)
    expect(shown[0]).toBe('search_memory')
    expect(shown).not.toContain('propose_note')
    const afterLooking = pickTools(
      all(),
      [...steps, { tool: 'search_memory', args: {}, observation: '[today] what I did today' }],
    ).map((t) => t.name)
    expect(afterLooking[0]).toBe('run_procedure')
  })
  const all = (): AgentTool[] =>
    ['search_memory', 'read_note', 'find_procedure', 'propose_note', 'open_page', 'read_open_page', 'type_into', 'click_on', 'ask_person', 'run_procedure'].map(
      (name) => tool(name),
    )

  it('offers the notebook and a way onto the web from the very first step', () => {
    const names = pickTools(all(), []).map((t) => t.name)
    expect(names).toContain('search_memory')
    expect(names).toContain('open_page')
    expect(names.length).toBeLessThanOrEqual(5)
  })

  it('once a page is open, reading it comes first — and only reading', () => {
    const names = pickTools(all(), [
      { tool: 'open_page', args: {}, observation: 'page "X": ...' },
    ]).map((t) => t.name)
    expect(names.slice(0, 2)).toEqual(expect.arrayContaining(['read_open_page', 'open_page']))
  })

  it('an empty notebook earns the web and the question — evidence, not vocabulary', () => {
    const names = pickTools(all(), [
      { tool: 'search_memory', args: {}, observation: 'nothing in the vault about "helm values"' },
    ]).map((t) => t.name)
    expect(names).toContain('open_page')
    expect(names).toContain('ask_person')
  })

  it('a found procedure puts the runner on the menu', () => {
    const names = pickTools(all(), [
      {
        tool: 'find_procedure',
        args: {},
        observation: 'found "포털 공지 확인" (id: rt-1): 1. Open x. Nothing to fill — call run_procedure with {"id": "rt-1", "slots": {}}',
      },
    ]).map((t) => t.name)
    expect(names).toContain('run_procedure')
  })

  it('never exceeds the menu cap, whatever the state', () => {
    for (const steps of [[], [{ tool: 'open_page', args: {}, observation: 'x' }]])
      expect(pickTools(all(), steps).length).toBeLessThanOrEqual(5)
  })
})

describe('the loop remembers the conversation', () => {
  it('carries recent turns into the prompt, so a follow-up has a subject', async () => {
    const prompts: string[] = []
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        return '{"tool": "answer", "args": {"text": "yes, it is done"}}'
      },
    })
    const { deps: d } = await deps('loop-history', [tool('search_memory')], engine)
    await runAgentLoop(d, '다 한거야?', {
      history: [
        { role: 'user', text: 'ai 최신 동향 찾아줘' },
        { role: 'assistant', text: '웹에서 찾아왔습니다' },
      ],
    })
    expect(prompts[0]).toContain('ai 최신 동향 찾아줘')
    expect(prompts[0]).toContain('context for what is being asked')
  })
})

describe('parsePendingCall', () => {
  it('reads the unmade call as data, so the app can offer it as a button', () => {
    const call = parsePendingCall('call run_procedure with {"id": "rt-1", "slots": {"entry": "shipped it"}}')
    expect(call).toEqual({ tool: 'run_procedure', args: { id: 'rt-1', slots: { entry: 'shipped it' } } })
    expect(parsePendingCall(undefined)).toBeNull()
    expect(parsePendingCall('nothing to do here')).toBeNull()
    expect(parsePendingCall('call run_procedure with {broken')).toBeNull()
  })
})

describe('a hung call', () => {
  it('keeps the work already gathered instead of losing the whole turn', async () => {
    const search = tool('search_memory')
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => {
        call++
        if (call === 1) return '{"tool": "search_memory", "args": {"query": "deploys"}}'
        throw new Error('[engram] timed out after 180000ms')
      },
      'BOT-ANSWER': 'here is what I found before it stalled',
    })
    const { deps: d } = await deps('loop-hung', [search], engine)
    const result = await runAgentLoop(d, 'what did we decide')
    expect(result.answer).toContain('here is what I found before it stalled')
    expect(result.answer).not.toContain('Stopped:')
    expect(result.answer).not.toContain('timed out after')
    expect(result.incomplete).toContain('timed out after 180000ms')
    expect(result.steps).toHaveLength(1)
  })

  it('with nothing gathered, the real error reaches the caller', async () => {
    const engine = new MockEngine({
      'BOT-STEP': () => {
        throw new Error('[engram] timed out after 180000ms')
      },
    })
    const { deps: d } = await deps('loop-hung-empty', [tool('search_memory')], engine)
    await expect(runAgentLoop(d, 'anything')).rejects.toThrow('timed out')
  })

  it('a model that writes nothing ends the turn with nothing to say in one call, while a chore that gets nothing back still fails', async () => {
    let calls = 0
    const engine = new MockEngine({ 'BOT-STEP': () => { calls++; return ' \n' } })
    const { deps: d } = await deps('loop-silent', [tool('search_memory')], engine)
    await expect(runAgentLoop(d, '창고 재고 바뀐 거 있으면 알려줘')).resolves.toMatchObject({ answer: '', steps: [] })
    expect(calls).toBe(1)
    await expect(collectResult(engine, { prompt: 'JOB: BOT-STEP', workdir: d.workdir })).rejects.toThrow('empty engine result')
  })
})

describe('a question to the person', () => {
  it('ends the loop as the answer, instead of guessing on', async () => {
    const ask = tool('ask_person', async (args) => `ASK: ${String(args['question'])}`)
    const engine = new MockEngine({
      'BOT-STEP': '{"tool": "ask_person", "args": {"question": "사내 포털 주소가 어떻게 되나요?"}}',
    })
    const { deps: d } = await deps('loop-ask', [ask], engine)
    const result = await runAgentLoop(d, '포털에서 공지 좀 확인해줘')
    expect(result.answer).toBe('사내 포털 주소가 어떻게 되나요?')
    expect(result.asked).toBe(true)
    expect(result.steps).toHaveLength(1)
  })
})

describe('the one nudge', () => {
  it('sends the model back once when it describes the call instead of making it', async () => {
    const finder = tool('find_procedure', async () => 'found "Daily log" (id: rt-1). call run_procedure with {"id": "rt-1", "slots": {}}')
    const runner = tool('run_procedure')
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => {
        call++
        if (call === 1) return '{"tool": "find_procedure", "args": {"task": "log"}}'
        if (call === 2) return '{"tool": "answer", "args": {"text": "you should run the procedure"}}'
        return '{"tool": "run_procedure", "args": {"id": "rt-1", "slots": {}}}'
      },
      'BOT-ANSWER': 'posted',
    })
    const { deps: d } = await deps('loop-nudge', [finder, runner], engine)
    const result = await runAgentLoop(d, 'post the log')
    expect(runner.calls).toEqual([{ id: 'rt-1', slots: {} }])
    expect(result.steps.some((s) => s.tool === 'note-to-self')).toBe(true)
  })

  it('nudges once and no more — a model that will not act still gets to finish', async () => {
    const finder = tool('find_procedure', async () => 'found "Daily log" (id: rt-1). call run_procedure with {"id": "rt-1", "slots": {}}')
    const runner = tool('run_procedure')
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': () => {
        call++
        return call === 1
          ? '{"tool": "find_procedure", "args": {"task": "log"}}'
          : '{"tool": "answer", "args": {"text": "the person should run it"}}'
      },
    })
    const { deps: d } = await deps('loop-nudge-once', [finder, runner], engine)
    const result = await runAgentLoop(d, 'post the log')
    expect(result.answer).toBe('the person should run it')
    expect(runner.calls).toEqual([])
    expect(result.pending).toContain('run_procedure')
  })
})

describe('an outstanding call survives the steps taken to prepare it', () => {
  it('is still pending after a lookup, and forgotten once it is made', async () => {
    const finder = tool('find_procedure', async () => 'found "Daily log" (id: rt-1). call run_procedure with {"id": "rt-1", "slots": {}}')
    const search = tool('search_memory')
    const runner = tool('run_procedure')
    const prompts: string[] = []
    let call = 0
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        call++
        if (call === 1) return '{"tool": "find_procedure", "args": {"task": "log"}}'
        if (call === 2) return '{"tool": "search_memory", "args": {"query": "today"}}'
        if (call === 3) return '{"tool": "run_procedure", "args": {"id": "rt-1", "slots": {}}}'
        return '{"tool": "answer", "args": {"text": "posted"}}'
      },
    })
    const { deps: d } = await deps('loop-outstanding', [finder, search, runner], engine)
    const result = await runAgentLoop(d, 'post the log')
    expect(prompts[2]).toContain('Suggested next move: call run_procedure')
    expect(prompts[3]).not.toContain('Suggested next move')
    expect(result.pending).toBeUndefined()
    expect(runner.calls).toEqual([{ id: 'rt-1', slots: {} }])
  })
})

describe('the step schema pins the arguments of each tool', () => {
  it('gives every tool its own branch, carrying the argument shape it needs', async () => {
    let seen: unknown = null
    const engine = new MockEngine({ 'BOT-STEP': '{"tool": "answer", "args": {"text": "ok"}}' })
    const paths = await initVault(await tmpVaultRoot('loop-schema'), { git: false })
    const tools = botTools({ paths, retrieve: async () => [] })
    const spy = {
      id: engine.id,
      detect: () => engine.detect(),
      run(job: Parameters<MockEngine['run']>[0]) {
        if (/JOB: BOT-STEP/.test(job.prompt)) seen = job.jsonSchema
        return engine.run(job)
      },
    }
    await runAgentLoop({ engine: spy, workdir: engineCwd(paths), tools }, 'anything')
    const schema = seen as { oneOf: { properties: { tool: { const: string }; args: { properties?: object } } }[] }
    expect(Array.isArray(schema.oneOf)).toBe(true)
    const search = schema.oneOf.find((one) => one.properties.tool.const === 'search_memory')!
    expect(search.properties.args).toMatchObject({ properties: { query: { type: 'string' } } })
    const answer = schema.oneOf.find((one) => one.properties.tool.const === 'answer')!
    expect(answer.properties.args).toMatchObject({ properties: { text: { type: 'string' } } })
  })
})

describe('detectLoop', () => {
  it('names the two stuck shapes and nothing else', () => {
    expect(detectLoop(['a'])).toBeNull()
    expect(detectLoop(['a', 'a'])).toBe('repetition')
    expect(detectLoop(['a', 'b', 'a', 'b'])).toBe('oscillation')
    expect(detectLoop(['a', 'b', 'c', 'd'])).toBeNull()
    expect(detectLoop(['a', 'b', 'a', 'c'])).toBeNull()
  })
})

describe('botTools — every write ends in a card', () => {
  it('propose_note files a review card and writes NOTHING into notes/', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-propose'), { git: false })
    const tools = botTools({ paths, retrieve: async () => [] })
    const propose = tools.find((t) => t.name === 'propose_note')!
    const before = await readdir(paths.notes)
    const observation = await propose.run({ title: 'Weekly report path', body: 'Portal → Reports → Weekly.' }, CTX)
    expect(observation).toContain('waiting for the person')
    expect(await readdir(paths.notes)).toEqual(before)
    const cards = await listCards(paths)
    expect(cards).toHaveLength(1)
    expect(cards[0]!.proposed).toContain('Weekly report path')
  })

  it('find_procedure matches by name, and shows the shelf with exact calls when it cannot', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-find'), { git: false })
    await addRoutine(paths, {
      name: 'Weekly report upload',
      steps: [{ kind: 'open', url: 'https://portal.example/reports' }, { kind: 'read' }],
    })
    await addRoutine(paths, {
      name: 'Portal notices',
      steps: [{ kind: 'open', url: 'https://portal.example/notices' }, { kind: 'read' }],
    })
    const tools = botTools({ paths, retrieve: async () => [] })
    const find = tools.find((t) => t.name === 'find_procedure')!
    expect(await find.run({ task: 'upload the weekly report' }, CTX)).toContain('found "Weekly report upload"')
    const miss = await find.run({ task: 'water the plants' }, CTX)
    expect(miss).toContain('nothing written down matches')
    expect(miss).toContain('Weekly report upload')
    expect(miss).toContain('run_procedure')
  })

  it('shows a single saved procedure as a candidate without assuming it matches', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-find-one'), { git: false })
    const only = await addRoutine(paths, {
      name: 'Post the daily work log',
      steps: [
        { kind: 'open', url: 'https://portal.example/log' },
        { kind: 'type', target: { text: 'Entry' }, text: '{{entry}}' },
        { kind: 'click', target: { text: 'Submit' } },
      ],
    })
    const find = botTools({ paths, retrieve: async () => [] }).find((t) => t.name === 'find_procedure')!
    const found = await find.run({ task: '오늘 업무일지 올리기' }, CTX)
    expect(found).toContain('nothing written down matches')
    expect(found).toContain('Post the daily work log')
    expect(found).toContain(only.id)
    expect(found).toContain('Blanks to fill: entry')
    const unrelated = await find.run({ task: 'Compare a supplier quote' }, CTX)
    expect(unrelated).not.toContain('found "Post the daily work log"')
    expect(unrelated).toContain('Make that call only when a saved name IS this very job')
  })

  it('search_memory answers with titled excerpts and honest emptiness', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-search'), { git: false })
    const tools = botTools({
      paths,
      retrieve: async (query) =>
        query === 'deploys'
          ? [{ id: 'n-1', title: 'Deploy decision', body: 'Fridays only.', created: '2026-08-01T00:00:00Z' }]
          : [],
    })
    const search = tools.find((t) => t.name === 'search_memory')!
    expect(await search.run({ query: 'deploys' }, CTX)).toContain('[Deploy decision] (id: n-1) Fridays only.')
    const miss = await search.run({ query: 'nothing' }, CTX)
    expect(miss).toContain('nothing in the vault')
    expect(miss).toContain('try again')
  })
})

describe('botTools — the web, given as freedoms rather than destinations', () => {
  const courier = {
    async fetchPage(url: string) {
      if (url === 'https://walled.example/')
        return { url, title: 'Sign in', text: 'please log in', wall: 'login' as const }
      if (url === 'https://thin.example/')
        return {
          url,
          title: 'Front',
          text: '홈 뉴스 로그인',
          links: Array.from({ length: 12 }, (_, i) => ({ text: `메뉴 ${i}`, url: `https://thin.example/${i}` })),
        }
      if (url === 'https://notice.example/short')
        return { url, title: '공지', text: '9월 2일부터 VPN 주소가 바뀝니다. 배포 신청은 9월 12일까지입니다.', links: [] }
      return { url, title: 'One', text: `the page said something useful. ${'detail '.repeat(80)}` }
    },
    async readOpen() {
      return { url: 'https://one.example/after', title: 'After', text: `what came up. ${'detail '.repeat(80)}` }
    },
    async typeInto(field: string) {
      return { ok: field === 'Search' }
    },
    async clickOn(target: string) {
      return { ok: target === 'Submit' }
    },
  }

  it('names no engine and no site — the model supplies the address', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-free'), { git: false })
    const names = botTools({ paths, retrieve: async () => [], courier }).map((t) => t.name)
    expect(names).not.toContain('web_search')
    expect(names).not.toContain('search_site')
    expect(names).not.toContain('research')
    expect(names).toEqual(expect.arrayContaining(['open_page', 'read_open_page', 'search_web']))
    expect(names).not.toContain('type_into')
    expect(names).not.toContain('click_on')
    const offline = botTools({ paths, retrieve: async () => [] }).map((t) => t.name)
    expect(offline).not.toContain('open_page')
  })

  it('open_page reads any address and refuses a non-address', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-open'), { git: false })
    const open = botTools({ paths, retrieve: async () => [], courier }).find((t) => t.name === 'open_page')!
    const answer = await open.run({ url: 'https://one.example/article' }, CTX)
    expect(answer).toContain('the page said something useful')
    expect(await open.run({ url: 'naver' }, CTX)).toContain('full web address')
    expect(await open.run({ url: 'https://walled.example/' }, CTX)).toContain('sign in')
    expect(await open.run({ url: 'https://thin.example/' }, CTX)).toContain('mostly links')
    const listed = await open.run({ url: 'https://thin.example/' }, CTX)
    expect(listed).toContain('a list of links')
    expect(listed).toContain('메뉴 3 — https://thin.example/3')
    expect(await open.run({ url: 'https://notice.example/short' }, CTX)).toContain('page "')
  })

  it('asks the person instead of guessing', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-ask'), { git: false })
    const ask = botTools({ paths, retrieve: async () => [] }).find((t) => t.name === 'ask_person')!
    expect(await ask.run({ question: '사내 포털 주소가 어떻게 되나요?' }, CTX)).toBe(
      'ASK: ' + JSON.stringify({ question: '사내 포털 주소가 어떻게 되나요?', options: [] }),
    )
  })

  it('run_procedure hands the id and the filled blanks to the host', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-runproc'), { git: false })
    await addRoutine(paths, {
      name: 'Weekly report upload',
      steps: [
        { kind: 'open', url: 'https://portal.example/reports' },
        { kind: 'type', target: { text: 'Body' }, text: '{{summary}}' },
        { kind: 'click', target: { text: 'Submit' } },
      ],
    })
    const saved = (await listRoutines(paths))[0]!
    const calls: { id: string; slots: Record<string, string> }[] = []
    const tools = botTools({
      paths,
      retrieve: async () => [],
      runProcedure: async (id, slots) => {
        calls.push({ id, slots })
        return 'the procedure finished'
      },
    })
    const found = await tools.find((t) => t.name === 'find_procedure')!.run({ task: 'weekly report' }, CTX)
    expect(found).toContain('Blanks to fill: summary')
    expect(found).toContain(saved.id)

    const run = tools.find((t) => t.name === 'run_procedure')!
    const having = { ...CTX, read: 'the release notes say we shipped it on Thursday' }
    expect(await run.run({ id: saved.id, slots: { summary: 'shipped it' } }, having)).toBe('the procedure finished')
    expect(calls).toEqual([{ id: saved.id, slots: { summary: 'shipped it' } }])
    expect(await run.run({}, CTX)).toContain('needs the procedure id')

    calls.length = 0
    const invented = await run.run({ id: saved.id, summary: '없음' }, { ...CTX, read: 'nothing of the sort' })
    expect(calls).toEqual([])
    expect(invented).toContain('nowhere in anything you have read')
  })
})

describe('propose_edit and propose_file — writing is always a proposal', () => {
  it('propose_edit raises a supersede card against the real note, and refuses a phantom', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-edit'), { git: false })
    const note = await createNote(paths, { body: '# Deploy\n\nFridays.' })
    const tools = botTools({ paths, retrieve: async () => [] })
    const edit = tools.find((t) => t.name === 'propose_edit')!
    expect(await edit.run({ id: note.front.id, body: '# Deploy\n\nTuesdays now.' }, CTX)).toContain('review')
    const cards = await listCards(paths)
    expect(cards).toHaveLength(1)
    expect(cards[0]!.cardType).toBe('supersede')
    expect(cards[0]!.targets).toEqual([note.front.id])
    expect((await readdir(paths.notes)).length).toBe(1)
    expect(await edit.run({ id: 'n-does-not-exist', body: 'x' }, CTX)).toContain('nothing to edit')
  })

})

describe('carriedSteps', () => {
  const barren = (tool: string) => ({ tool, args: {}, observation: 'nothing in the vault' })
  const finding = (tool: string, text: string) => ({ tool, args: {}, observation: text.padEnd(300, ' .') })

  it('keeps the page that answered over the look-ups that found nothing', () => {
    const steps = [
      finding('open_page', 'the address changes on the 2nd'),
      barren('search_memory'),
      barren('search_memory'),
      barren('find_procedure'),
      barren('search_memory'),
    ]
    const carried = carriedSteps(steps, 2)
    expect(carried.map((s) => s.tool)).toContain('open_page')
  })

  it('keeps them in the order they happened', () => {
    const steps = [finding('open_page', 'first'), barren('search_memory'), finding('read_open_page', 'second')]
    expect(carriedSteps(steps, 3).map((s) => s.tool)).toEqual(['open_page', 'search_memory', 'read_open_page'])
  })

  it('falls back to the recent ones when nothing carried much', () => {
    const steps = [barren('a'), barren('b'), barren('c')]
    expect(carriedSteps(steps, 2).map((s) => s.tool)).toEqual(['b', 'c'])
  })
})

describe('a follow-up sees the conversation', () => {
  it('puts the earlier turns in the prompt, above the rules', async () => {
    const prompts: string[] = []
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        return JSON.stringify({ tool: 'answer', args: { text: 'the 2nd' } })
      },
    })
    const { deps: d } = await deps('loop-history', [tool('search_memory')], engine)
    await runAgentLoop(d, 'that date again?', {
      history: [
        { role: 'user', text: 'when does the address change?' },
        { role: 'assistant', text: 'it changes on the 2nd' },
      ],
    })
    const prompt = prompts[0]!
    expect(prompt).toContain('it changes on the 2nd')
    expect(prompt.indexOf('it changes on the 2nd')).toBeLessThan(prompt.indexOf('Tools:'))
    expect(prompt).not.toContain('Suggested next move')
    expect(prompt.indexOf('- answer:')).toBeLessThan(prompt.indexOf('- search_memory:'))
  })

  it('still leads with the answer when a saved-job check was seeded first', async () => {
    const prompts: string[] = []
    const engine = new MockEngine({
      'BOT-STEP': (prompt) => {
        prompts.push(prompt)
        return JSON.stringify({ tool: 'answer', args: { text: 'the 2nd' } })
      },
    })
    const knows = tool('find_procedure', async () => 'NOTHING-TAUGHT: no saved procedure matches this')
    const { deps: d } = await deps('loop-history-seeded', [tool('search_memory'), knows], engine)
    await runAgentLoop(d, 'that date again?', {
      history: [
        { role: 'user', text: 'when does the address change?' },
        { role: 'assistant', text: 'it changes on the 2nd' },
      ],
    })
    const prompt = prompts[0]!
    expect(prompt).toContain('NOTHING-TAUGHT')
    expect(prompt.indexOf('- answer:')).toBeLessThan(prompt.indexOf('- search_memory:'))
    expect(prompt).not.toContain('Suggested next move')
  })
})

describe('find_procedure: a shared verb is not a match', () => {
  it('needs the name\'s subject in the ask, or two of its words', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-findproc'), { git: false })
    await addRoutine(paths, { name: '포털 공지 확인', steps: [{ kind: 'open', url: 'https://portal.example/notices' }, { kind: 'read' }] })
    await addRoutine(paths, {
      name: '업무일지 올리기',
      steps: [{ kind: 'open', url: 'https://portal.example/log' }, { kind: 'type', target: { text: 'Entry' }, text: '{{entry}}' }],
    })
    const find = botTools({ paths, retrieve: async () => [] }).find((t) => t.name === 'find_procedure')!
    expect(await find.run({ task: '주간 보고서 사이트에 올리기' }, CTX)).toContain('nothing written down matches')
    expect(await find.run({ task: '오늘 업무일지 올려줘' }, CTX)).toContain('found "업무일지 올리기"')
    expect(await find.run({ task: '포털 공지 확인해줘' }, CTX)).toContain('found "포털 공지 확인"')
  })
})

describe('a blank is filled from the ask, and keeps what it was shown when the ask says nothing', () => {
  it('runs with the person\'s own words in the blank, and the shown value where they said nothing', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-slot-default'), { git: false })
    const routine = await addRoutine(paths, {
      name: '회의실 예약',
      steps: [
        { kind: 'open', url: 'https://portal.example/rooms' },
        { kind: 'type', target: { text: 'Room' }, text: '{{Room}}', example: '회의실 A' },
        { kind: 'type', target: { text: 'When' }, text: '{{When}}', example: '내일 10시' },
        { kind: 'click', target: { text: 'Book' } },
      ],
    })
    const seen: Record<string, string>[] = []
    const run = botTools({
      paths,
      retrieve: async () => [],
      runProcedure: async (_id, slots) => {
        seen.push(slots)
        return 'booked'
      },
    }).find((t) => t.name === 'run_procedure')!
    const told = await run.run({ id: routine.id, slots: { Room: '회의실 C' } }, { task: '회의실 C 내일 오후 3시로 예약해줘', read: '' })
    expect(told).toContain('booked')
    expect(seen[0]).toEqual({ Room: '회의실 C', When: '내일 10시' })
    const refused = await run.run({ id: routine.id, slots: { Room: '회의실 Z', When: '모레' } }, { task: '회의실 예약해줘', read: '' })
    expect(refused).toContain('nowhere in anything you have read')
  })
})

describe('a job that posts and already ran today runs again only with the person\'s yes', () => {
  it('passes "again" through to the host, and nothing else from the args', async () => {
    const paths = await initVault(await tmpVaultRoot('tools-again'), { git: false })
    const routine = await addRoutine(paths, { name: 'Log', steps: [{ kind: 'open', url: 'https://portal.example/log' }, { kind: 'type', target: { text: 'Entry' }, text: '{{Entry}}' }] })
    const seen: { slots: Record<string, string>; again?: boolean }[] = []
    const run = botTools({
      paths,
      retrieve: async () => [],
      runProcedure: async (_id, slots, _signal, again) => {
        seen.push({ slots, ...(again !== undefined ? { again } : {}) })
        return 'ran'
      },
    }).find((t) => t.name === 'run_procedure')!
    await run.run({ id: routine.id, slots: { Entry: 'shipped it' }, again: true }, { task: 'post that I shipped it, yes again', read: '' })
    expect(seen[0]).toEqual({ slots: { Entry: 'shipped it' }, again: true })
    await run.run({ id: routine.id, Entry: 'shipped it' }, { task: 'post that I shipped it', read: '' })
    expect(seen[1]).toEqual({ slots: { Entry: 'shipped it' }, again: false })
  })
})

describe('progressive-disclosure skills reach the bot', () => {
  const draft = { title: 'Deploy checklist', description: 'When deploying the sample service', body: '## Steps\n- drain\n- deploy\n- verify' }
  async function withSkill(name: string): Promise<Awaited<ReturnType<typeof initVault>>> {
    const paths = await initVault(await tmpVaultRoot(name), { git: false })
    const notes = Array.from({ length: 3 }, (_, i) =>
      ({ front: { id: `n-${i}`, type: 'note' as const, status: 'current' as const, supersedes: [], derived_from: [], decay: 'slow' as const, timeline: 'inferred' as const, created: '2026-08-01T00:00:00.000Z', updated: '2026-08-01T00:00:00.000Z', context: 'sample' }, body: `# 배포 함정 ${i}: 반드시 확인\nbody` }))
    const [candidate] = skillCandidates(notes, {})
    await installSkill(paths, candidate!, draft)
    return paths
  }

  it('open_skill reads the how-to in full, named as a saved how-to', async () => {
    const paths = await withSkill('skill-open')
    const open = botTools({ paths, retrieve: async () => [] }).find((t) => t.name === 'open_skill')!
    const body = await open.run({ name: 'engram-sample' }, CTX)
    expect(body).toContain('"engram-sample" (a saved how-to):')
    expect(body).toContain('- verify')
    expect(await open.run({ name: 'engram-nope' }, CTX)).toContain('no skill named')
    const stale = botTools({ paths, retrieve: async () => [], skillNotes: () => [] }).find(t => t.name === 'open_skill')!
    expect(await stale.run({ name: 'engram-sample' }, CTX)).toContain('may be outdated')
  })

  it('the skill index rides in the step prompt, bodies do not', () => {
    const skills = [{ name: 'engram-sample', description: 'When deploying the sample service' }]
    const prompt = stepPrompt('deploy it', [], [], undefined, undefined, undefined, true, skills)
    expect(prompt).toContain('engram-sample: When deploying the sample service')
    expect(prompt).toContain('Saved how-tos you can open for recurring jobs.')
    expect(prompt).not.toContain('- verify')
  })

  it('keeps open_skill reachable in a busy menu and carries its complete returned body', () => {
    const all = ['read_desktop', 'look_desktop', 'desktop_action', 'ask_person', 'search_memory', 'propose_note', 'search_web', 'open_skill'].map(name => tool(name))
    expect(pickTools(all, []).map(t => t.name)).toContain('open_skill')
    const observation = 'a'.repeat(7000) + '\nFinal safety constraint'
    expect(stepPrompt('Work', all, [{ tool: 'open_skill', args: { name: 'sample' }, observation }])).toContain('Final safety constraint')
    expect(stepPrompt('Review', all, [{ tool: 'word_read', args: {}, observation: JSON.stringify({ file: 'C:/report.docx', revision: 'a'.repeat(32), content: [{ text: observation }] }) }])).toContain('Final safety constraint')
  })
})

it('enforces document readback in the non-session loop too', async () => {
  let call = 0
  const engine = new MockEngine({ 'BOT-STEP': () => ++call === 1
    ? '{"tool":"ppt_build","args":{}}' : '{"tool":"answer","args":{"text":"Done"}}' })
  const { deps: d } = await deps('office-readback-loop', [tool('ppt_build', async () => JSON.stringify({ saved: 'C:/proposal.pptx' }))], engine)
  const result = await runAgentLoop(d, 'Build the proposal', { guided: false })
  expect(result.incomplete).toContain('read back')
  expect(result.answer).toBe('Done')
})

it('skill reference text is not evidence for filling user data into a form', async () => {
  let call = 0
  let evidence = ''
  const engine = new MockEngine({ 'BOT-STEP': () => [
    '{"tool":"open_skill","args":{"name":"sample"}}',
    '{"tool":"type_text","args":{"text":"example"}}',
    '{"tool":"answer","args":{"text":"Done"}}',
  ][call++]! })
  const { deps: d } = await deps('skill-not-evidence', [
    tool('open_skill', async () => 'Example: invented customer name'),
    tool('type_text', async (_args, context) => { evidence = context.read ?? ''; return 'typed' }),
  ], engine)
  await runAgentLoop(d, 'Fill the field', { guided: false })
  expect(evidence).not.toContain('invented customer')
})
