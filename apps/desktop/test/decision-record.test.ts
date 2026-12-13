import { readFileSync } from 'node:fs'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { appendBotTurn, createBot, formatAsk, initVault, readBotTranscript, recordedAsk } from 'core'
import { conversation } from '../../../packages/core/src/agent-history.js'
import { createBotThreads } from '../src/renderer/src/lib/botThreads.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: { onEvent: () => () => undefined } }))
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')

const scratch: string[] = []
afterEach(async () => { await Promise.all(scratch.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

const render = (messages: Awaited<ReturnType<typeof readBotTranscript>>) => renderToStaticMarkup(createElement(BotMessages, { messages, busy: false, workLines: [] }))

it.each([
  ['picked', 'Oak'],
  ['typed', 'Maple'],
] as const)('keeps a %s decision as one recorded fact through later turns and restart', async (source, answer) => {
  const root = await mkdtemp(join(tmpdir(), 'decision-record-')); scratch.push(root)
  const paths = await initVault(root, { git: false })
  const bot = await createBot(paths, { name: 'Mina' })
  const question = 'Which bench should we use?'
  const first = formatAsk(question, ['Oak', 'Pine'])
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: first, at: '2026-12-13T00:00:00Z' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: answer, askAnswer: source, at: '2026-12-13T00:01:00Z' })
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: `${answer} works.`, at: '2026-12-13T00:02:00Z' })
  await appendBotTurn(paths, bot.id, { role: 'user', text: 'Make a packing list.', at: '2026-12-13T00:03:00Z' })
  const second = formatAsk('Which bag fits?', ['Canvas', 'Leather'])
  await appendBotTurn(paths, bot.id, { role: 'assistant', text: second, at: '2026-12-13T00:04:00Z' })
  const raw = (await readFile(join(paths.cache, 'bot-chats', `${bot.id}.jsonl`), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { text: string })
  expect(raw.map(row => row.text)).toEqual([first, answer, `${answer} works.`, 'Make a packing list.', second])
  const turns = await readBotTranscript(paths, bot.id)
  expect(turns[0]).toMatchObject({ text: question, options: ['Oak', 'Pine'], question: true })
  expect(recordedAsk(turns, 0)?.answer).toEqual({ text: answer, source })
  expect(recordedAsk(turns, 4)?.answer).toBeUndefined()
  const html = render(turns)
  expect(html).toContain('Oak')
  expect(html).toContain(`You chose: ${answer}`)
  expect(recordedAsk(turns, 4)?.options).toEqual(['Canvas', 'Leather'])
  const context = conversation(turns.map(turn => ({ role: turn.role, text: turn.text, at: turn.at, options: turn.options, question: turn.question, askAnswer: turn.askAnswer }))).join('\n')
  expect(context).toContain(`The person answered "${answer}" to the preceding question (${source === 'picked' ? 'picked from the options' : 'typed freely'})`)
  expect(context.match(new RegExp(`The person answered "${answer}"`, 'g'))).toHaveLength(1)
  expect(context).toContain('Make a packing list.')
  expect(context).toContain('Which bag fits?')
})

it('keeps model and person words free of host answer markers', () => {
  const source = formatAsk('Choose a route?', ['North', 'South', 'West', 'East', 'Center'])
  expect(JSON.parse(source.slice(5))).toEqual({ question: 'Choose a route?', options: ['North', 'South', 'West', 'East', 'Center'] })
  const ask = readFileSync(new URL('../../../packages/core/src/ask.ts', import.meta.url), 'utf8')
  const history = readFileSync(new URL('../../../packages/core/src/agent-history.ts', import.meta.url), 'utf8')
  expect(ask.slice(ask.indexOf('export function presentAsk'), ask.indexOf('export function recordedAsk'))).toMatch(/return \{ question, options: /)
  expect(history).not.toContain('askText(')
})

it.each([
  ['picked', 'Pine'],
  [undefined, 'Birch'],
] as const)('records the reply source at submission', (choiceSource, answer) => {
  const store = createBotThreads()
  store.load('room', [{ role: 'assistant', text: 'Which tree?', options: ['Oak', 'Pine'] }])
  store.begin('room', answer, [], false, false, choiceSource)
  expect(recordedAsk(store.thread('room').messages, 0)?.answer).toEqual({ text: answer, source: choiceSource ?? 'typed' })
})
