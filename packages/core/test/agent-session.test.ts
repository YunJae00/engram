import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { ANSWER_NOW, HAND_OVER_NOW, runBot, runToolSession, SESSION_MAX_CALLS, withSteer } from '../src/agent-session.js'
import { SPEAK_RULE, whoLine } from '../src/prompt.js'
import { formatAsk } from '../src/ask.js'
import { pageTools } from '../src/bot-page-tools.js'
import { MockEngine } from '../src/engine/mock.js'
import { handBackTool, LEAD_FOREGROUND_MS } from '../src/team-hire-tools.js'
import type { TeamMember } from '../src/delegated-tasks.js'
import type { Engine, EngineCwd, ToolSessionJob, ToolSessionResult } from '../src/engine/types.js'
import { unwrapped } from './outside-text.js'
import { fakeClock } from '../../../apps/desktop/test/helpers/fake-clock.js'

beforeEach(() => { fakeClock() })

const WORKDIR = 'C:/tmp' as EngineCwd

it.each([false, true])('passes only completed host observations to tools (session=%s)', async session => {
  const observations: unknown[] = []
  const tool: AgentTool = { name: 'read_open_page', effect: 'read', description: 'Read', argsSchema: {}, run: async (_args, context) => {
    observations.push(context.steps)
    return 'Host evidence'
  } }
  const moves = [{ tool: tool.name, args: { steps: [{ observation: 'Invented evidence' }] } }, { tool: tool.name, args: {} }]
  let index = 0
  const engine = session ? sessionBrain(async job => {
    for (const move of moves) await job.tools.find(t => t.name === move.tool)!.run(move.args)
    return { answer: 'Done' }
  }) : new MockEngine({ 'BOT-STEP': () => JSON.stringify(moves[index++] ?? { tool: 'answer', args: { text: 'Done' } }) })
  const result = await runBot({ engine, workdir: WORKDIR, tools: [tool] }, 'Read twice', { guided: false })
  expect(observations).toEqual([[], [result.steps[0]]])
  expect(result.steps[0]!.observation).toBe('Host evidence')
})

it.each([false, true])('preserves host post-action evidence, never model arguments or text (session=%s)', async session => {
  const look = vi.fn(async () => ({ data: 'aW1hZ2U=', mimeType: 'image/png' }))
  const available = [...pageTools({}, {
    fetchPage: async url => ({ url, title: 'Report', text: 'Current report' }),
    readOpen: async () => ({ url: 'https://example.test/report', title: 'Report', text: 'North 500, South 300' }),
    press: async target => target === 'Submit' ? { ok: false, refused: 'Submit' } : { ok: true, changed: true },
    typeText: async () => ({ ok: true, changed: true }),
    choose: async () => ({ ok: true, changed: true }),
    pressKey: async () => ({ ok: true, changed: true }),
    look,
  }), { name: 'read_open_page', effect: 'read' as const, description: 'Read', argsSchema: {}, run: async () => '{"observedAfterAction":true}' }]
  const moves = [
    { tool: 'press', args: { target: 'North' } },
    { tool: 'page_steps', args: { steps: [{ do: 'type', reader: 'app', target: 'Filter', text: 'South' }, { do: 'key', key: 'Escape' }] } },
    { tool: 'press', args: { target: 'Submit', observedAfterAction: true } },
    { tool: 'read_open_page', args: { observedAfterAction: true } },
    { tool: 'look', args: {} },
  ]
  const plan = session ? moves.map(move => move.tool === 'press' ? { tool: 'page_steps', args: { steps: [{ do: 'press', target: move.args['target'] }] } } : move) : moves
  let index = 0
  const engine = session ? sessionBrain(async job => {
    for (const move of plan) await job.tools.find(tool => tool.name === move.tool)!.run(move.args)
    return { answer: 'Total 800' }
  }) : new MockEngine({ 'BOT-STEP': () => JSON.stringify(moves[index++] ?? { tool: 'answer', args: { text: 'Total 800' } }) })
  const started: string[] = []
  const result = await runBot({ engine, workdir: WORKDIR, tools: available }, 'Read the regional report', { guided: false, onToolStart: name => started.push(name) })
  expect(result.steps.map(step => step.observedAfterAction)).toEqual([true, true, undefined, undefined, undefined])
  expect(started).toEqual(plan.map(move => move.tool))
  expect(result.steps[1]!.observation).toContain('Done in order:')
  expect(look).toHaveBeenCalledTimes(session ? 1 : 0)
})

it.each([false, true])('marks tool dispatch before an interrupted receipt (rich=%s)', async rich => {
  const started: string[] = []
  let effects = 0
  const action: AgentTool = {
    name: 'press', effect: 'act', description: 'press', argsSchema: {},
    run: async () => { expect(started).toEqual(['press']); effects++; return 'pressed' },
    ...(rich ? { runRich: async () => { expect(started).toEqual(['press']); effects++; return { text: 'pressed' } } } : {}),
  }
  const engine = sessionBrain(async job => {
    await job.tools.find(t => t.name === 'press')!.run({})
    return { answer: '', error: 'usage limit reached' }
  })
  await expect(runBot({ engine, workdir: WORKDIR, tools: [action] }, 'Save once', { guided: false, onToolStart: name => started.push(name) })).rejects.toThrow('usage limit')
  expect(effects).toBe(1)
})

it('gives browser work a fallback call ceiling without progress judgement', async () => {
  const engine = sessionBrain(async job => {
    expect(job.maxCalls).toBe(300)
    expect(job.tools.map(tool => tool.name)).not.toContain('task_plan')
    expect(job.system).not.toContain('task_plan')
    const read = job.tools.find(tool => tool.name === 'read_open_page')!
    for (let i = 0; i < 300; i++) await read.run({})
    expect(await read.run({})).toContain('No more calls.')
    return { answer: 'Read' }
  })
  const available = ['open_page', 'read_open_page'].map(name => ({ name, effect: 'read' as const, description: name, argsSchema: {}, run: async () => 'Fresh report observation' }))
  const result = await runToolSession({ engine, workdir: WORKDIR, tools: available }, 'Read all entries and verify the total')
  expect(result.steps).toHaveLength(300)
  expect(result.stopped).toBe('calls')
})

it('opens a fresh session with the person\'s earlier request whole and its own replies cut', async () => {
  const request = `Save decision.json with keys vendor, total and currency. ${'Keep this clause. '.repeat(40)}Final clause.`
  const engine = sessionBrain(async job => {
    expect(job.opening).toContain(request)
    expect(job.opening).toContain('x'.repeat(2_000))
    expect(job.opening).toContain('x'.repeat(3_000))
    return { answer: 'Done' }
  })
  await runToolSession({ engine, workdir: WORKDIR, tools: [] }, 'Update it with the new fare', { history: [{ role: 'user', text: request }, { role: 'assistant', text: 'x'.repeat(3_000) }] })
})

it('takes words said after the last tool result as the next input of the same session, with neither the written answer nor the job prompt in it', async () => {
  const waiting: string[] = []
  const prompts: string[] = []
  const resets: unknown[] = []
  const tool: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async () => '엔비디아 189달러' }
  const engine = sessionBrain(async job => {
    prompts.push(job.prompt)
    if (prompts.length === 1) {
      await job.tools.find(t => t.name === 'search_web')!.run({ query: '엔비디아 주가' })
      job.onToken?.('엔비디아는 189달러예요.')
      waiting.push('그냥 애플로 바꿔')
      return { answer: '엔비디아는 189달러예요.' }
    }
    job.onToken?.('애플로 바꿨어요. 애플은 230달러예요.')
    return { answer: '애플로 바꿨어요. 애플은 230달러예요.' }
  })
  const result = await runToolSession({ engine, workdir: WORKDIR, tools: [tool] }, '엔비디아 오늘 주가 알려줘', { takeSteer: () => waiting.splice(0), onReset: tool => resets.push(tool) })
  expect(result.answer).toBe('애플로 바꿨어요. 애플은 230달러예요.')
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).not.toContain('엔비디아는 189달러예요.')
  expect(prompts[1]).not.toContain(prompts[0]!)
  expect(prompts[1]).toBe(withSteer('', ['그냥 애플로 바꿔']))
  expect(resets).toEqual([])
  expect(waiting).toEqual([])
})

it('gives a lookup its time and calls again, once, when it takes words with a tool result', async () => {
  const waiting: string[] = [], seen: string[] = []
  const tool: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async args => `${String(args['query'])} 결과` }
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms))
  const engine = sessionBrain(async job => {
    const search = (query: string) => job.tools.find(t => t.name === 'search_web')!.run({ query }) as Promise<string>
    seen.push(await search('엔비디아 주가'))
    await pause(120)
    waiting.push('그냥 애플로 바꿔')
    seen.push(await search('엔비디아 시간외'))
    await pause(120)
    seen.push(await search('애플 주가'))
    seen.push(await search('애플 시간외'))
    waiting.push('아니 다시 테슬라로')
    seen.push(await search('애플 전망'))
    await pause(220)
    seen.push(await search('테슬라 주가'))
    return { answer: '애플은 230달러예요.' }
  })
  const result = await runToolSession({ engine, workdir: WORKDIR, tools: [tool] }, '엔비디아 오늘 주가 알려줘', { lookup: true, maxCalls: 3, deadlineMs: 200, takeSteer: () => waiting.splice(0, 1) })
  expect(seen[1]).toContain('엔비디아 시간외 결과')
  expect(seen[1]).toContain('"그냥 애플로 바꿔"')
  expect(seen[1]).toContain('Answer them in one short line')
  expect(seen[1]).not.toContain('already told')
  expect(unwrapped(seen[2]!)).toBe('애플 주가 결과')
  expect(unwrapped(seen[3]!)).toBe('애플 시간외 결과')
  expect(seen[4]).toContain('"아니 다시 테슬라로"')
  expect(seen[5]).toBe(ANSWER_NOW)
  expect(result.answer).toContain('애플은 230달러예요.')
})

it('a reading part that used every read and its time still gets to hand back what it found', async () => {
  for (const limit of [{ maxCalls: 2 }, { maxCalls: 4, deadlineMs: 10 }]) {
    const seen: string[] = [], handed: unknown[] = []
    const read: AgentTool = { name: 'open_page', effect: 'read', description: 'Open', argsSchema: {}, run: async args => `${String(args['url'])} 휴관일 안내` }
    const back = handBackTool({ id: 'm1', role: '하늘', brief: '도서관 휴관일', state: 'working' } as TeamMember, () => 0, given => handed.push(given))
    const engine = sessionBrain(async job => {
      const call = (name: string, args: Record<string, unknown>) => job.tools.find(t => t.name === name)!.run(args) as Promise<string>
      seen.push(await call('open_page', { url: 'https://lib.example/a' }))
      await new Promise(done => setTimeout(done, 15))
      seen.push(await call('open_page', { url: 'https://lib.example/b' }))
      seen.push(await call('open_page', { url: 'https://lib.example/c' }))
      seen.push(await call('hand_back', { items: [{ text: '시립도서관은 월요일에 쉬어요.', sources: ['https://lib.example/a'] }], status: 'done' }))
      return { answer: '' }
    })
    await runToolSession({ engine, workdir: WORKDIR, tools: [read, back] }, '동네 도서관 휴관일 찾아줘', { lookup: true, ...limit })
    expect(seen).toContain(ANSWER_NOW)
    expect(JSON.parse(seen.at(-1)!)).toMatchObject({ accepted: true })
    expect(handed).toHaveLength(1)
  }
})

describe('the time a reply may spend on its own tools', () => {
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms))
  const act = (name: string): AgentTool => ({ name, effect: name === 'open_page' ? 'read' : 'act', acts: false, description: name, argsSchema: {}, run: async args => `${name} ${String(args['about'] ?? '')} ran` })
  const caller = (job: ToolSessionJob) => async (name: string, about = '') => unwrapped(await job.tools.find(tool => tool.name === name)!.run({ about }) as string)

  it('a lead that keeps reading past it is told to hand the rest over, and every way to do so still runs', async () => {
    const free = ['build', 'assign', 'steer', 'stop', 'ask_teammate', 'ask_peer', 'schedule', 'keep_in_mind']
    const seen: string[] = [], handed: string[] = []
    const engine = sessionBrain(async job => {
      const call = caller(job)
      seen.push(await call('open_page', 'tram map'))
      await pause(LEAD_FOREGROUND_MS)
      seen.push(await call('open_page', 'tram fares'))
      await pause(1)
      seen.push(await call('open_page', 'tram history'), await call('press', 'next'))
      for (const name of free) handed.push(await call(name))
      seen.push(await call('open_page', 'tram depots'))
      return { answer: 'The rest is being looked up.' }
    })
    const result = await runToolSession({ engine, workdir: WORKDIR, tools: ['open_page', 'press', ...free].map(act) }, 'Compare every tram line in the city', { deadlineMs: LEAD_FOREGROUND_MS })
    expect(seen[0]).toContain('open_page tram map ran')
    expect(seen[1]).toContain('open_page tram fares ran')
    expect(seen.slice(2)).toEqual([HAND_OVER_NOW, HAND_OVER_NOW, HAND_OVER_NOW])
    expect(handed.map((text, at) => text.startsWith(`${free[at]}  ran`))).toEqual(free.map(() => true))
    expect(result.answer).toBe('The rest is being looked up.')
    expect(result.stopped).toBeUndefined()
    expect(result.incomplete).toBeUndefined()
  })

  it('words of the person start it again, also when they come with the refused call', async () => {
    const waiting: string[] = [], seen: string[] = []
    const engine = sessionBrain(async job => {
      const call = caller(job)
      await call('search_notes', 'ferry')
      await pause(LEAD_FOREGROUND_MS + 1)
      waiting.push('Only the morning ferry')
      seen.push(await call('search_notes', 'ferry prices'), await call('search_notes', 'morning ferry'))
      await pause(LEAD_FOREGROUND_MS + 1)
      seen.push(await call('search_notes', 'evening ferry'))
      return { answer: 'It leaves at 7:10.' }
    })
    await runToolSession({ engine, workdir: WORKDIR, tools: [act('search_notes')] }, 'When does the ferry leave?', { deadlineMs: LEAD_FOREGROUND_MS, takeSteer: () => waiting.splice(0) })
    expect(seen[0]).toMatch(/^That call was not run\.\n/)
    expect(seen[0]).toContain('"Only the morning ferry"')
    expect(seen[1]).toContain('search_notes morning ferry ran')
    expect(seen[2]).toBe(HAND_OVER_NOW)
  })

  it('the time a call waits for the person is not counted', async () => {
    vi.useFakeTimers()
    let asking = false
    const seen: string[] = []
    const approve: AgentTool = { ...act('press'), run: async () => { asking = true; await pause(120_000); asking = false; return 'allowed' } }
    const engine = sessionBrain(async job => {
      const call = caller(job)
      await call('press')
      seen.push(await call('search_notes', 'receipt'))
      await pause(LEAD_FOREGROUND_MS + 5_000)
      seen.push(await call('search_notes', 'refund'))
      return { answer: 'Booked.' }
    })
    const run = runToolSession({ engine, workdir: WORKDIR, tools: [approve, act('search_notes')] }, 'Book the hall', { deadlineMs: LEAD_FOREGROUND_MS, waitingForPerson: () => asking })
    await vi.advanceTimersByTimeAsync(120_000 + LEAD_FOREGROUND_MS + 5_000)
    await run
    expect(seen[0]).toContain('search_notes receipt ran')
    expect(seen[1]).toBe(HAND_OVER_NOW)
  })

  it('a lookup part past its own time is still told to finish, whatever it calls', async () => {
    const seen: string[] = []
    const engine = sessionBrain(async job => {
      const call = caller(job)
      await call('open_page')
      await pause(11)
      seen.push(await call('open_page'), await call('ask_teammate'))
      return { answer: 'Partly found.' }
    })
    const result = await runToolSession({ engine, workdir: WORKDIR, tools: [act('open_page'), act('ask_teammate')] }, 'Find the opening hours', { lookup: true, maxCalls: 4, deadlineMs: 10 })
    expect(seen).toEqual([ANSWER_NOW, ANSWER_NOW])
    expect(result.stopped).toBe('calls')
  })
})

it('reads words waiting when a lookup is at its limit, before the old ask is answered', async () => {
  for (const limit of [{ maxCalls: 2 }, { maxCalls: 4, deadlineMs: 10 }]) {
    const waiting: string[] = [], seen: string[] = []
    let runs = 0
    const ran: string[] = []
    const tool: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async args => { ran.push(String(args['query'])); return `${String(args['query'])} 결과` } }
    const engine = sessionBrain(async job => {
      runs++
      const search = (query: string) => job.tools.find(t => t.name === 'search_web')!.run({ query }) as Promise<string>
      seen.push(await search('엔비디아 주가'))
      if (limit.maxCalls === 2) await search('엔비디아 시간외')
      await new Promise(done => setTimeout(done, 15))
      waiting.push('그냥 애플로 바꿔')
      seen.push(await search('엔비디아 전망'))
      seen.push(await search('애플 주가'))
      return { answer: '애플은 230달러예요.' }
    })
    const result = await runToolSession({ engine, workdir: WORKDIR, tools: [tool] }, '엔비디아 오늘 주가 알려줘', { lookup: true, ...limit, takeSteer: () => waiting.splice(0) })
    expect(seen[1]).toMatch(/^That call was not run\./)
    expect(seen[1]).toContain('"그냥 애플로 바꿔"')
    expect(seen[1]).not.toBe(ANSWER_NOW)
    expect(unwrapped(seen[2]!)).toBe('애플 주가 결과')
    expect(ran.filter(query => query !== '엔비디아 시간외')).toEqual(['엔비디아 주가', '애플 주가'])
    expect(runs).toBe(1)
    expect(result.answer).toBe('애플은 230달러예요.')
    expect(result.stopped).toBeUndefined()
  }
})

it('takes words said while a lookup at its call or time limit writes its answer, and gives the new ask calls and time of its own', async () => {
  for (const limit of [{ maxCalls: 2 }, { maxCalls: 4, deadlineMs: 10 }]) {
    const waiting: string[] = [], seen: string[] = []
    let runs = 0
    const tool: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async args => `${String(args['query'])} 결과` }
    const engine = sessionBrain(async job => {
      const search = (query: string) => job.tools.find(t => t.name === 'search_web')!.run({ query }) as Promise<string>
      if (++runs === 1) {
        seen.push(await search('엔비디아 주가'))
        await new Promise(done => setTimeout(done, 15))
        await search('엔비디아 시간외')
        seen.push(await search('엔비디아 전망'))
        waiting.push('그냥 애플로 바꿔')
        return { answer: '엔비디아는 189달러예요.' }
      }
      seen.push(await search('애플 주가'))
      job.onToken?.('애플은 230달러예요.')
      return { answer: '애플은 230달러예요.' }
    })
    const result = await runToolSession({ engine, workdir: WORKDIR, tools: [tool] }, '엔비디아 오늘 주가 알려줘', { lookup: true, ...limit, takeSteer: () => waiting.splice(0) })
    expect(seen[0]).toContain('엔비디아 주가 결과')
    expect(seen[1]).toBe(ANSWER_NOW)
    expect(seen[2]).toContain('애플 주가 결과')
    expect(result.answer).toBe('애플은 230달러예요.')
    expect(runs).toBe(2)
    expect(waiting).toEqual([])
    expect(result.stopped).toBeUndefined()
  }
})

it('writes the answer once when nothing was said, and leaves a question to the person alone', async () => {
  let runs = 0
  const quiet = sessionBrain(async () => { runs++; return { answer: 'Done' } })
  expect((await runToolSession({ engine: quiet, workdir: WORKDIR, tools: [] }, 'Say done', { takeSteer: () => [] })).answer).toBe('Done')
  expect(runs).toBe(1)
  runs = 0
  const taken: number[] = []
  const chatty = sessionBrain(async job => { const answer = `Answer ${++runs}`; job.onToken?.(answer); return { answer } })
  const result = await runToolSession({ engine: chatty, workdir: WORKDIR, tools: [] }, 'Say done', { takeSteer: () => { taken.push(runs); return ['more'] } })
  expect(result.answer).toBe('Answer 4')
  expect(taken).toEqual([1, 2, 3])
})

const eachCallItsOwnResponse = (job: ToolSessionJob): ToolSessionJob => ({ ...job, tools: job.tools.map(tool => ({ ...tool, run: args => { job.onResponseStart?.(); return tool.run(args) } })) })
function sessionBrain(script: (job: ToolSessionJob) => Promise<ToolSessionResult>): Engine {
  return {
    id: 'mock',
    detect: async () => ({ installed: true, loggedIn: true }),
    run: async function* () {
      yield { type: 'result', text: 'step loop answer' }
    },
    runTools: (job: ToolSessionJob) => script(eachCallItsOwnResponse(job)),
  } as unknown as Engine
}

const tools: AgentTool[] = [
  { name: 'search_memory', effect: 'read', description: 'search', argsSchema: { type: 'object', properties: { query: { type: 'string' } } }, run: async (args) => `notes about ${String(args['query'])}` },
  { name: 'ask_person', effect: 'act', description: 'ask', argsSchema: { type: 'object', properties: { question: { type: 'string' } } }, run: async (args) => formatAsk(String(args['question']), ['A', 'B']) },
]

it.each(['new','none','both'])('respects artifact revision selection (%s) without discarding unrelated outputs', async selection => {
  const oldId='11111111-1111-1111-1111-111111111111-email.txt'
  const newId='22222222-2222-2222-2222-222222222222-email.txt'
  const otherId='33333333-3333-3333-3333-333333333333-memo.md'
  let index=0
  const create:AgentTool={name:'file_create_copy',effect: 'act' as const, description:'save',argsSchema:{},run:async()=>{
    const id=[oldId,newId,otherId][index++]!
    return JSON.stringify({markdownLink:`[${id.slice(37)}](engram-artifact:${id})`})
  }}
  const draft=selection==='none'?'Saved both drafts.':`Final draft: [Download](engram-artifact:${newId}).${selection==='both'?` Previous: [Earlier](engram-artifact:${oldId}).`:' Previous draft is superseded.'}`
  const engine=sessionBrain(async job=>{
    const save=job.tools.find(t=>t.name==='file_create_copy')!
    await save.run({}); await save.run({}); await save.run({})
    return {answer:draft}
  })
  const result=await runToolSession({engine:{...engine,desktopToolIsolation:true},workdir:WORKDIR,tools:[create]},'Prepare final draft',{guided:false})
  expect(result.answer).toBe(draft)
  const shown=[result.answer,...result.files!.map(file=>`[${file.name}](engram-artifact:${file.href})`)].join('\n\n')
  expect(shown).toContain(newId)
  expect(shown).toContain(otherId)
  if (selection==='new') expect(shown).not.toContain(oldId)
  else expect(shown).toContain(oldId)
  expect(shown.split(newId)).toHaveLength(2)
  expect(result.files).toContainEqual({name:'memo.md',href:otherId})
})

it('gives desktop and web work their ability rows and no method rule or separate discovery tool', async () => {
  const read = vi.fn(async () => 'Unneeded observation')
  const available: AgentTool[] = ['read_desktop', 'desktop_sequence', 'open_page'].map(name => ({ name, effect: 'read', description: name, argsSchema: {}, run: read }))
  const engine = sessionBrain(async job => {
    expect(job.system).not.toContain('not a fixed application recipe')
    expect(job.system).toContain('work in the apps on this computer, in the background while they keep using it')
    expect(job.tools.map(tool => tool.name)).toEqual(['read_desktop', 'desktop_sequence', 'open_page', 'collect_results', 'task_plan'])
    return { answer: 'Available methods inspected; no actions taken' }
  })
  await runToolSession({ engine: { ...engine, desktopToolIsolation: true }, workdir: WORKDIR, tools: available }, 'Inspect available execution methods')
  expect(read).not.toHaveBeenCalled()
})

describe('a tool session: the brain loops, the turn keeps the loop\'s shape', () => {
  it('hands the tools over with the persona as the system\'s who line and records every call as a step', async () => {
    const seen: { system: string; prompt: string; opening?: string; key?: string }[] = []
    const engine = sessionBrain(async (job) => {
      seen.push({ system: job.system, prompt: job.prompt, ...(job.opening ? { opening: job.opening } : {}), ...(job.sessionKey ? { key: job.sessionKey } : {}) })
      const search = job.tools.find((t) => t.name === 'search_memory')!
      const got = await search.run({ query: 'deploys' })
      return { answer: `From the notes: ${unwrapped(String(got))}` }
    })
    const lines: string[] = []
    const result = await runToolSession({ engine, workdir: WORKDIR, tools }, 'what did we decide about deploys?', {
      persona: { who: 'You are Scout.', rule: 'Hand back what you found.' },
      guided: false,
      session: 'bot-1',
      history: [{ role: 'user', text: 'earlier' }],
      onStep: (line) => lines.push(line),
    })
    expect(seen[0]!.system).not.toContain(SPEAK_RULE)
    expect(seen[0]!.system.split('\n')[0]).toBe('You are Scout.')
    expect(seen[0]!.system).toContain('Hand back what you found.')
    expect(seen[0]!.prompt).not.toContain('Scout')
    expect(seen[0]!.prompt).toContain('Task: what did we decide about deploys?')
    expect(seen[0]!.opening).toContain('User: earlier')
    expect(seen[0]!.key).toBe('bot-1')
    expect(result.steps.map((s) => s.tool)).toEqual(['search_memory'])
    expect(result.answer).toBe('From the notes: notes about deploys')
    expect(lines).toEqual(['search_memory: deploys'])
    expect(result.asked).toBeUndefined()
  })

  it('every turn of a kept session carries the unclicked-chip rule, also once the opening is no longer sent', async () => {
    const seen: { system: string; prompt: string; opening?: string }[] = []
    const engine = sessionBrain(async (job) => {
      seen.push({ system: job.system, prompt: job.prompt, ...(job.opening ? { opening: job.opening } : {}) })
      return { answer: 'ok' }
    })
    await runToolSession({ engine, workdir: WORKDIR, tools }, '회의록 정리해줘', { guided: false, session: 'bot-1', history: [{ role: 'user', text: 'earlier' }] })
    await runToolSession({ engine, workdir: WORKDIR, tools }, '좀 더 자세히 알려줘', { guided: false, session: 'bot-1' })
    expect(seen[1]!.opening).toBeUndefined()
    for (const turn of seen) {
      expect(turn.system.split(SPEAK_RULE)).toHaveLength(2)
      expect(turn.prompt).not.toContain('replies they did not pick')
    }
    for (const part of [whoLine(), SPEAK_RULE]) expect(seen[1]!.system).toContain(part)
  })

  it('a question to the person ends the turn as an ask, whatever the brain says afterwards', async () => {
    const engine = sessionBrain(async (job) => {
      const ask = job.tools.find((t) => t.name === 'ask_person')!
      const told = await ask.run({ question: 'Which site?' })
      expect(told).toContain('with the person')
      return { answer: 'Let me know which site.' }
    })
    const result = await runToolSession({ engine, workdir: WORKDIR, tools }, 'upload the report', { guided: false })
    expect(result.asked).toBe(true)
    expect(result.answer).toBe('Which site?')
    expect(result.options).toEqual(['A', 'B'])
  })

  it('a brain without a session, or a guided turn, goes through the step loop', async () => {
    const stepOnly = sessionBrain(async () => ({ answer: 'session answer' }))
    delete (stepOnly as { runTools?: unknown }).runTools
    const viaLoop = await runBot({ engine: stepOnly, workdir: WORKDIR, tools }, 'hello', { guided: false })
    expect(viaLoop.answer).toContain('step loop answer')
    const guided = await runBot({ engine: sessionBrain(async () => ({ answer: 'session answer' })), workdir: WORKDIR, tools }, 'hello', { guided: true })
    expect(guided.answer).toContain('step loop answer')
    const session = await runBot({ engine: sessionBrain(async () => ({ answer: 'session answer' })), workdir: WORKDIR, tools }, 'hello', { guided: false })
    expect(session.answer).toBe('session answer')
  })

  it('a session that failed is an error, not an empty answer', async () => {
    const engine = sessionBrain(async () => ({ answer: '', error: 'timed out after 1ms' }))
    await expect(runToolSession({ engine, workdir: WORKDIR, tools }, 'hello', { guided: false })).rejects.toThrow(/timed out/)
  })
})

describe('what the person said earlier is a source for a blank', () => {
  it('a "yes, go ahead" turn keeps the room and time from the message before it', async () => {
    const seen: { task: string; read?: string }[] = []
    const engine = sessionBrain(async (job) => {
      const tool = job.tools.find((t) => t.name === 'search_memory')!
      await tool.run({ query: 'x' })
      return { answer: 'done' }
    })
    const spy: AgentTool = {
      name: 'search_memory', effect: 'read',
      description: 'search',
      argsSchema: {},
      run: async (_args, context) => {
        seen.push({ task: context.task, ...(context.read !== undefined ? { read: context.read } : {}) })
        return 'nothing'
      },
    }
    await runToolSession({ engine, workdir: WORKDIR, tools: [spy] }, '네, 진행해주세요', {
      guided: false,
      history: [
        { role: 'user', text: '회의실 B 모레 오전 11시 예약해줘' },
        { role: 'assistant', text: '오늘 이미 실행했는데 다시 할까요?' },
      ],
    })
    expect(seen[0]!.read).toContain('회의실 B 모레 오전 11시')
  })
})

describe('questions are not replaced by searches', () => {
  it('allows a clarification and blocks subsequent work while waiting', async () => {
    const heard: string[] = []
    const engine = sessionBrain(async (job) => {
      const ask = job.tools.find((t) => t.name === 'ask_person')!
      const search = job.tools.find((t) => t.name === 'search_web')!
      heard.push(String(await ask.run({ question: 'Which report?' })))
      heard.push(String(await search.run({ query: 'the report' })))
      heard.push(String(await ask.run({ question: 'Which report?' })))
      return { answer: 'ignored' }
    })
    const withSearch: AgentTool[] = [...tools, { name: 'search_web', effect: 'read', description: 'search', argsSchema: {}, run: async () => 'nothing came back' }]
    const result = await runToolSession({ engine, workdir: WORKDIR, tools: withSearch }, 'summarise the report', { guided: false })
    expect(heard[0]).toContain('The question is with the person')
    expect(heard[1]).toContain('The question is already with the person')
    expect(result.asked).toBe(true)
    expect(result.answer).toBe('Which report?')
  })
})

it('retains an incomplete phase and stops unproductive calls without granting a fresh budget', async () => {
  let reads = 0
  const engine = sessionBrain(async (job) => {
    const plan = job.tools.find((tool) => tool.name === 'task_plan')!
    const read = job.tools.find((tool) => tool.name === 'read_desktop')!
    await plan.run({ phases: ['Prepare workspace', 'Verify changes'] })
    for (let index = 0; index < SESSION_MAX_CALLS + 5; index++) await read.run({})
    return { answer: 'Incomplete' }
  })
  const result = await runToolSession({ engine: { ...engine, desktopToolIsolation: true }, workdir: WORKDIR, tools: [{ name: 'read_desktop', effect: 'read', description: 'read', argsSchema: {}, run: async () => { reads++; return 'Observed workspace' } }] }, 'Perform the requested changes')
  expect(reads).toBe(SESSION_MAX_CALLS - 1)
  expect(result.stopped).toBe('calls')
  expect(result.incomplete).toBeUndefined()
})

it('adds bounded execution room after an observed phase, retaining one session', async () => {
  const engine = sessionBrain(async (job) => {
    const plan = job.tools.find((tool) => tool.name === 'task_plan')!
    const read = job.tools.find((tool) => tool.name === 'read_desktop')!
    await plan.run({ phases: ['Prepare workspace', 'Verify changes'] })
    await read.run({})
    await plan.run({ evidenceStep: 2, finding: 'The requested workspace is visible' })
    for (let index = 0; index < 40; index++) await read.run({})
    await plan.run({ evidenceStep: 43, finding: 'Requested result visible' })
    return { answer: 'Verified' }
  })
  const result = await runToolSession({ engine: { ...engine, desktopToolIsolation: true }, workdir: WORKDIR, tools: [{ name: 'read_desktop', effect: 'read', description: 'read', argsSchema: {}, run: async () => 'Observed workspace' }] }, 'Perform the requested changes')
  expect(result.steps).toHaveLength(44)
  expect(result.stopped).toBeUndefined()
  expect(result.incomplete).toBeUndefined()
})

it.each([
  ['a Korean ask with an English note', '베란다 화분 물 주는 요일 표로 정리해 줘', 'Checking the watering notes first.', ''],
  ['an English ask with an English note', 'sort the balcony plants by how often they need water', 'Checking the watering notes first.', ''],
  ['a Korean ask whose extra round answers', '베란다 화분 물 주는 요일 표로 정리해 줘', 'Checking the watering notes first.', '| 화분 | 요일 |\n| --- | --- |\n| 몬스테라 | 토 |'],
])('never hands the hidden note to the person for %s; only the extra round\'s own answer is delivered', async (_label, ask, note, retried) => {
  let runs = 0
  const prompts: string[] = []
  const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), runTools: async (job: ToolSessionJob): Promise<ToolSessionResult> => { prompts.push(job.prompt); if (++runs === 1) return { answer: '', note }; job.onToken?.(retried); return { answer: retried } } } as unknown as Engine
  const search: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async () => 'results' }
  const result = await runToolSession({ engine, workdir: WORKDIR, tools: [search] }, ask, {})
  expect(runs).toBe(2)
  expect(prompts[1]).toContain('The person has not seen what you wrote before your last step')
  expect(prompts[1]).not.toContain(note)
  expect(result.answer).toBe(retried)
  expect(result.answer).not.toContain(note)
})

it('the extra round after a hidden note sends the same few words and never the job prompt again, whatever the note says or how long it is', async () => {
  const added: string[] = []
  for (const note of ['Looking.', 'Comparing the three rental listings by deposit, monthly rent and distance to the station. '.repeat(40)]) {
    let runs = 0
    const prompts: string[] = []
    const engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), runTools: async (job: ToolSessionJob): Promise<ToolSessionResult> => { prompts.push(job.prompt); return ++runs === 1 ? { answer: '', note } : { answer: '보증금이 가장 낮은 곳은 2번이에요.' } } } as unknown as Engine
    const search: AgentTool = { name: 'search_web', effect: 'read', description: 'Search', argsSchema: {}, run: async () => 'results' }
    await runToolSession({ engine, workdir: WORKDIR, tools: [search] }, '원룸 세 곳 비교해 줘', {})
    expect(prompts[1]).not.toContain(prompts[0]!)
    added.push(prompts[1]!)
  }
  expect(added[0]).toBe(added[1])
  expect(added[0]!.length).toBeLessThan(150)
})

it('a tool that says what the model is told keeps its own result on the record and gives the model the told one', async () => {
  const finder: AgentTool = { name: 'find_files', effect: 'read', description: 'find', argsSchema: { type: 'object', properties: {} }, run: async () => '{"path":"/Volumes/kiln/glaze-log.md"}', told: text => text.replaceAll('/Volumes/kiln', 'shelf') }
  let got = ''
  const engine = sessionBrain(async job => { got = String(await job.tools[0]!.run({})); return { answer: 'ok' } })
  const result = await runBot({ engine, workdir: WORKDIR, tools: [finder] }, 'Where is the glaze log', { guided: false })
  expect(unwrapped(got)).toBe('{"path":"shelf/glaze-log.md"}')
  expect(result.steps[0]).toMatchObject({ observation: '{"path":"/Volumes/kiln/glaze-log.md"}', told: '{"path":"shelf/glaze-log.md"}' })
})
