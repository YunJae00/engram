import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import * as core from 'core'
import { UTILITY_BASE } from 'core'
import { contextText } from '../../../packages/core/src/prompt.js'

vi.mock('../src/main/flog.js', () => ({ flog: () => undefined }))
vi.mock('../src/main/process-client.js', () => ({ spawnRuntime: () => undefined }))

import { CodexVoice } from '../src/main/engine-codex-voice.js'
import type { CodexRpcFactory } from '../src/main/codex-native.js'

const main = (file: string): URL => new URL(`../src/main/${file}`, import.meta.url)
const codexSays = (answers: (words: string) => string, sent: { method: string; params: Record<string, unknown> }[] = [], gate: Promise<void> = Promise.resolve()): CodexRpcFactory => (_options, notify) => {
  let threads = 0
  return {
    initialize: async () => {},
    shutdown: async () => {},
    send: async (method, params) => {
      sent.push({ method, params })
      if (method === 'thread/start') return { thread: { id: `thread-${++threads}` } }
      if (method === 'turn/start') {
        const ids = { threadId: String(params['threadId']), turnId: `turn-${sent.length}` }
        const text = answers(String((params['input'] as { text: string }[])[0]!.text))
        void gate.then(() => { notify('item/agentMessage/delta', { ...ids, delta: text }); notify('item/completed', { ...ids, item: { type: 'agentMessage', text } }); notify('turn/completed', { ...ids, turn: { status: 'completed' } }) })
        return { turn: { id: ids.turnId } }
      }
      return {}
    },
  }
}

describe('no quick voice: the first line is the lead\'s own, and a one-shot answers only its prompt', () => {
  it('has no Claude quick voice and no engine with a quick call', () => {
    expect(existsSync(main('engine-claude-voice.ts'))).toBe(false)
    for (const file of ['engine-claude.ts', 'engine-codex.ts']) expect(readFileSync(main(file), 'utf8'), file).not.toMatch(/\bquick\(|warmQuick|VoiceSession/)
  })

  it('reads only the prompt it was given, each on a thread of its own', async () => {
    const sent: { method: string; params: Record<string, unknown> }[] = []
    const voice = new CodexVoice({ rpc: codexSays(words => `answer to ${words}`, sent), env: {}, config: [], cwd: '/work' })
    expect(await voice.ask('이번 주말 등산 코스 골라줘')).toEqual({ text: 'answer to 이번 주말 등산 코스 골라줘' })
    expect(await voice.ask('사진 폴더 날짜별로 나눠줘')).toEqual({ text: 'answer to 사진 폴더 날짜별로 나눠줘' })
    voice.close()
    expect(sent.filter(one => one.method === 'turn/start').map(one => one.params['threadId'])).toEqual(['thread-1', 'thread-2'])
  })

  it('is busy only while its one answer is still coming', async () => {
    let release = (): void => undefined
    const gate = new Promise<void>(done => { release = done })
    const voice = new CodexVoice({ rpc: codexSays(() => '반납일은 금요일이에요.', [], gate), env: {}, config: [], cwd: '/work' })
    const answer = voice.ask('도서관 반납일 알려줘')
    await vi.waitFor(() => expect(voice.busy).toBe(true))
    release()
    await answer
    expect(voice.busy).toBe(false)
    voice.close()
  })

  it('offers no hand-off: core has no hand-off tool, no decision function and no first-line prompt', () => {
    for (const gone of ['HAND_OFF_TOOL', 'QUICK_BASE', 'decision', 'ESCALATE_TOOL']) expect(gone in core, gone).toBe(false)
    expect('BUILD_TOOL' in core).toBe(true)
  })

  it('streams a one-shot\'s text as it comes', async () => {
    const voice = new CodexVoice({ rpc: codexSays(() => '화분 물 준 날짜부터 볼게요.'), env: {}, config: [], cwd: '/work' })
    const early: string[] = []
    expect(await voice.ask('베란다 화분 언제 물 줬는지 기록 찾아줘', { onText: delta => early.push(delta) })).toEqual({ text: '화분 물 준 날짜부터 볼게요.' })
    expect(early).toEqual(['화분 물 준 날짜부터 볼게요.'])
    voice.close()
  })

  it('adds no first-line text to any turn: a build step is told only the job it makes', () => {
    expect(contextText({})).toBe('')
    expect(contextText({ calendar: '2026-12-08 Tuesday' })).not.toMatch(/first line/i)
    expect(contextText({ build: { what: '시간표' } })).toBe('The lead handed this job to you to make: "시간표". Do it with your tools; a teammate\'s part is theirs.')
  })

  it('both engines send a one-shot with the same utility system text', async () => {
    const sent: { method: string; params: Record<string, unknown> }[] = []
    const codex = new CodexVoice({ rpc: codexSays(() => '네', sent), env: {}, config: [], cwd: '/work' })
    await codex.ask('토요일 첫 배 시간표 알려줘')
    codex.close()
    expect(sent.find(one => one.method === 'thread/start')!.params['baseInstructions']).toBe(UTILITY_BASE)
    expect(readFileSync(main('engine-claude.ts'), 'utf8')).toContain('systemPrompt: UTILITY_BASE')
  })
})

describe('one carrier of the first line: the lead\'s own words', () => {
  const outputs = ['세탁소 영업시간부터 볼게요.', ' 주차장 요금표 열게요. ', '', '{"text":"좋은 아침이에요!","hand_off":null}']

  it('a one-shot\'s scripted output comes back as written, never read as a decision', async () => {
    for (const output of outputs) {
      const codex = new CodexVoice({ rpc: codexSays(() => output), env: {}, config: [], cwd: '/work' })
      expect(await codex.ask('동네 세탁소 일요일에 하는지 봐줘'), output).toEqual({ text: output })
      codex.close()
    }
  })

  it('no product file parses a first-line decision', () => {
    for (const file of ['answer.ts', 'engine-codex-voice.ts', 'engine-codex.ts', 'engine-claude.ts']) expect(readFileSync(main(file), 'utf8'), file).not.toMatch(/decision\(|hand_off|handOff/)
  })
})
