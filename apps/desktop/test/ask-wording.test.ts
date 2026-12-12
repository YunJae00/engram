import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DelegatedTaskDto } from '../src/shared/types.js'
import type { BotMessage } from '../src/renderer/src/lib/botThreads.js'
import { REPO, repoSources } from './helpers/repo.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { tasksList: async () => [], onEvent: () => () => undefined } }))

const { Choices, roomPin } = await import('../src/renderer/src/components/Choices.js')
const { TaskApprovals } = await import('../src/renderer/src/components/TaskApprovals.js')

const offered = ['토요일 오전', '토요일 오후', '일요일 저녁']
const choiceWords = '세차는 언제 맡길까요?'
const jobWords = 'Which slot should I book for the car wash?'
const task = (question?: string) => ({ id: 'w1', botId: 'room', goal: '세차 예약', turns: 0, createdAt: '', updatedAt: '', state: 'waiting', approvals: [], log: [{ at: '2026-12-12T08:00:00.000Z', line: 'Waiting for your answer' }], ...question ? { question } : {} }) as DelegatedTaskDto

const findChoices = (node: ReactNode): ReactElement<{ question: string; options: readonly string[]; onPick?(text: string): void }> | undefined => {
  if (!isValidElement(node)) return Array.isArray(node) ? node.map(findChoices).find(Boolean) : undefined
  if (node.type === Choices) return node as ReactElement<{ question: string; options: readonly string[]; onPick?(text: string): void }>
  return findChoices((node.props as { children?: ReactNode }).children)
}

const draw = (props: Parameters<typeof TaskApprovals>[0]) => {
  let out: ReactElement | null = null
  const Probe = () => { out = TaskApprovals(props); return out }
  const html = renderToStaticMarkup(createElement(Probe))
  return { html, card: findChoices(out) }
}

describe('a choice card keeps every offered option whatever words the job kept for the same question', () => {
  const picked: string[] = []
  const ask = { question: choiceWords, options: offered, draft: '', onPick: (text: string) => { picked.push(text) }, focusComposer: () => undefined }

  it.each([
    ['different words, nothing shown yet', jobWords, undefined],
    ['different words, another bubble shown', jobWords, '다른 말'],
    ['same words', choiceWords, undefined],
    ['same words, shown', choiceWords, choiceWords],
    ['no job question', undefined, undefined],
  ])('%s', (_name, question, questionShown) => {
    picked.length = 0
    const { html, card } = draw({ botId: 'room', held: { loaded: true, task: task(question) }, ask, ...questionShown === undefined ? {} : { questionShown } })
    for (const option of offered) expect(html).toContain(`>${option}</button>`)
    expect(html.match(/data-testid="decision-choice"/g)).toHaveLength(1)
    expect(card?.props.options).toEqual(offered)
    expect(card?.props.question).toBe(choiceWords)
    card?.props.onPick?.(offered[1]!)
    expect(picked).toEqual([offered[1]])
  })

  it('through the room: the open choice wins over a job question worded differently, and the job question shows alone only when no choice is open', () => {
    const pick = { draft: '', onPick: () => undefined, focusComposer: () => undefined }
    const open: BotMessage[] = [{ role: 'user', text: '세차 예약해줘' }, { role: 'assistant', text: choiceWords, options: offered, question: true }]
    const pin = roomPin(open, false, task(jobWords), false, false, pick)
    expect([pin.ask.choice, pin.ask.question, pin.slot?.question, pin.slot?.options]).toEqual([true, false, choiceWords, offered])
    const plain: BotMessage[] = [{ role: 'user', text: '세차 예약해줘' }, { role: 'assistant', text: '', streaming: true }]
    const alone = roomPin(plain, true, task(jobWords), false, false, pick)
    expect([alone.ask.question, alone.slot?.question, alone.slot?.options]).toEqual([true, jobWords, []])
    const { html } = draw({ botId: 'room', held: { loaded: true, task: task(jobWords) }, ask: alone.slot })
    expect(html).toContain(jobWords)
    expect(html.match(/<section class="decision-card/g)).toHaveLength(1)
  })
})

it('what the person is asked is decided once, in roomAsk: only the base approval hide rule and the settled bubble compare a job question by its words, and the choice card is fed from the ask alone', () => {
  const pairs = repoSources(['apps/desktop/src/renderer', 'apps/desktop/src/shared']).flatMap(([file, text]) => text.split('\n').filter(line => /answerText\([^)]*\)(\.trim\(\))?\s*[!=]==|[!=]==\s*answerText\(|\.question(\.trim\(\))?\s*[!=]==|[!=]==\s*[\w?.]+\.question\b/.test(line)).map(line => `${file}: ${line.trim()}`))
  expect(pairs).toEqual([
    "apps/desktop/src/renderer/src/components/TaskApprovals.tsx: || (!!task.question && answerText(task.question).trim() === answerText(questionShown ?? '').trim())",
    "apps/desktop/src/shared/task-waits.ts: const bubble = !!task?.question && answerText(task.question).trim() === answerText(settled ?? '').trim()",
  ])
  const card = readFileSync(join(REPO, 'apps/desktop/src/renderer/src/components/TaskApprovals.tsx'), 'utf8')
  expect(card.match(/<Choices /g)).toHaveLength(1)
  expect(card).toMatch(/<Choices [^\n]*\{\.\.\.ask\}/)
  expect(card).not.toMatch(/<Choices [^\n]*task\./)
})
