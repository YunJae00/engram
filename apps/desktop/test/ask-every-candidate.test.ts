import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { botTools, teamTool, type Engine, type ToolSessionJob } from 'core'
import { DECISION_BUTTON_LIMIT, presentAsk } from '../../../packages/core/src/ask.js'
import { answer, openWorld } from '../src/main/answer.js'
import { choiceCommand, Choices, roomPin } from '../src/renderer/src/components/Choices.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

const crew = ['소담', '가람', '누리', '단비', '마중', '보늬', '시루', '아라', '윤슬', '하랑', '다봄', '해찬']
const pick = { draft: '', onPick: () => undefined, focusComposer: () => undefined }

async function asked(args: Record<string, unknown>, teammates: number): Promise<BotMessage[]> {
  const dir = await mkdtemp(join(tmpdir(), 'ask-every-')); scratch.push(dir)
  const engine = { id: 'mock', desktopToolIsolation: true, detect: async () => ({ installed: true, loggedIn: true }), run: async function* () { yield { type: 'result', text: '' } },
    runTools: async (job: ToolSessionJob) => { const said = await job.tools.find(one => one.name === 'ask_person')!.run(args, { task: job.prompt }); return { answer: said.startsWith('ASK: ') ? '' : '제가 정할게요.' } } } as unknown as Engine
  const world = await openWorld(dir, engine)
  if (teammates) await teamTool(world.paths, () => {}).run({ add: crew.slice(0, teammates).map(name => ({ name, role: '꽃집 배달' })) }, { task: '' })
  await answer(world, '화분 배달 하나 잡아줘', { tools: botTools({ paths: world.paths, retrieve: async () => [] }) })
  return world.history.map(turn => ({ role: turn.role, text: turn.text, ...(turn.options?.length ? { options: [...turn.options] } : {})}))
}

const buttons = (question: string, options: readonly string[]) => [...renderToStaticMarkup(createElement(Choices, { room: 'r', entered: false, question, options, lang: 'ko', ...pick })).matchAll(/class="decision-option"[^>]*>([^<]*)</g)].map(match => match[1])

const chosen = (options: readonly string[], target: number): string | undefined => options[choiceCommand(String(target + 1), options.length, -1).pick ?? -1]

describe('every candidate stays reachable with a bounded card', () => {
  it.each(Array.from({ length: crew.length + 1 }, (_, count) => count))('with %i teammates the presentation keeps every candidate', async count => {
    const history = await asked({ question: '누가 배달 갈까요?', who: true }, count)
    const slot = roomPin(history, false, null, false, false, pick).slot
    if (count < 2) { expect(slot).toBeUndefined(); return }
    expect(slot?.options).toEqual(crew.slice(0, count))
    expect(buttons(slot!.question, slot!.options)).toEqual(slot!.options.slice(0, DECISION_BUTTON_LIMIT))
    for (const [index, name] of crew.slice(0, count).entries()) {
      if (index < DECISION_BUTTON_LIMIT) expect(chosen(slot!.options, index)).toBe(name)
      else expect(renderToStaticMarkup(createElement(Choices, { room: 'r', entered: false, question: slot!.question, options: slot!.options, lang: 'ko', ...pick }))).toContain(name)
    }
  })

  it('with one teammate nothing is asked and the bot decides', async () => {
    const history = await asked({ question: '누가 배달 갈까요?', who: true }, 1)
    expect(history.at(-1)).toMatchObject({ role: 'assistant', text: '제가 정할게요.' })
    expect(roomPin(history, false, null, false, false, pick).slot).toBeUndefined()
  })

  it.each(Array.from({ length: crew.length + 1 }, (_, count) => count))('the bot\'s own %i answers all remain reachable', async count => {
    const own = crew.slice(0, count)
    const slot = roomPin(await asked({ question: '몇 시에 갈까요?', options: own }, 0), false, null, false, false, pick).slot
    if (!count) { expect(slot).toBeUndefined(); return }
    expect(slot?.options).toEqual(own)
    expect(buttons(slot!.question, slot!.options)).toEqual(slot!.options.slice(0, DECISION_BUTTON_LIMIT))
    for (const [index, name] of own.entries()) {
      if (index < DECISION_BUTTON_LIMIT) expect(chosen(slot!.options, index)).toBe(name)
      else expect(renderToStaticMarkup(createElement(Choices, { room: 'r', entered: false, question: slot!.question, options: slot!.options, lang: 'ko', ...pick }))).toContain(name)
    }
    if (count) expect(slot!.options.length).toBeGreaterThan(0)
  })

  it('the shared presentation bounds buttons while preserving names for typed replies', () => {
    for (let count = 0; count <= crew.length; count++) {
      const shown = presentAsk('누구 차례예요?', crew.slice(0, count))
      expect(shown.options).toEqual(crew.slice(0, count))
      expect(shown.question).toBe('누구 차례예요?')
    }
  })

  it('the button limit is defined once and no ask path silently drops candidates', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
    const sources = [read('../../../packages/core/src/ask.ts'), read('../src/renderer/src/components/Choices.tsx'), read('../../../packages/core/src/bot-tools.ts').split("name: 'ask_person'")[1]!.split('tools.push')[0]!]
    expect(sources[0]).toMatch(/export const DECISION_BUTTON_LIMIT = 4/)
    for (const source of sources.slice(1)) expect(source).not.toMatch(/maxItems:\s*\d|options\.slice\(|cardOptions\([^)]*\)\.slice\(|(?:OPTIONS_MAX|WHO_MAX|fitsCard)/)
  })
})
