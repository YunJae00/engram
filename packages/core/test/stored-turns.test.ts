import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { appendBotTurn, createBot, readBotTranscript, replaceBotTurn } from '../src/bots.js'
import { readBotTranscriptPage, readLastBotTurn } from '../src/bot-transcript.js'
import { listRows } from '../src/list-rows.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const at = (minute: number) => `2026-03-02T04:${String(minute).padStart(2, '0')}:00.000Z`
const PLAN = '3f2a9c1e-0000-4000-8000-00000000abcd-도면.pdf'
const KINDS: { kind: string; stored: Record<string, unknown>; read: Record<string, unknown> | null }[] = [
  { kind: 'a plain question from the person', stored: { role: 'user', text: '화분 물 언제 줘?', at: at(0) }, read: { role: 'user', text: '화분 물 언제 줘?', at: at(0) } },
  { kind: 'a plain answer', stored: { role: 'assistant', text: '흙이 마르면 주세요.', at: at(1) }, read: { role: 'assistant', text: '흙이 마르면 주세요.', at: at(1) } },
  { kind: 'a progress line', stored: { role: 'assistant', text: '찾아볼게요.', progress: true, work: ['search'], at: at(2) }, read: { role: 'assistant', text: '찾아볼게요.', progress: true, work: ['search'], at: at(2) } },
  { kind: 'a question stored as ASK JSON with choices', stored: { role: 'assistant', text: 'ASK: {"question":"어느 화분이요?","options":["거실 고무나무","창가 허브"]}', at: at(3) }, read: { role: 'assistant', text: '어느 화분이요?', options: ['거실 고무나무', '창가 허브'], at: at(3) } },
  { kind: 'a question stored as ASK JSON without choices', stored: { role: 'assistant', text: 'ASK: {"question":"화분이 몇 개예요?","options":[]}', at: at(4) }, read: { role: 'assistant', text: '화분이 몇 개예요?', at: at(4) } },
  { kind: 'a question stored as ASK text with an OPTIONS line', stored: { role: 'assistant', text: 'ASK: Which pot first?\nOPTIONS: ["Fern","Cactus"]', at: at(5) }, read: { role: 'assistant', text: 'Which pot first?', options: ['Fern', 'Cactus'], at: at(5) } },
  { kind: 'a question with choices stored on the row', stored: { role: 'assistant', text: '누구한테 맡길까요?', options: ['하린', '도겸'], at: at(6) }, read: { role: 'assistant', text: '누구한테 맡길까요?', options: ['하린', '도겸'], at: at(6) } },
  { kind: 'an answer with a replies block of several replies', stored: { role: 'assistant', text: '물은 주 1회면 돼요.\n\n```replies\n고마워\n비료도 알려줘\n```', at: at(7) }, read: { role: 'assistant', text: '물은 주 1회면 돼요.', at: at(7) } },
  { kind: 'an answer with a replies block of one reply', stored: { role: 'assistant', text: '좋아요.\n```replies\n고마워\n```', at: at(8) }, read: { role: 'assistant', text: '좋아요.', at: at(8) } },
  { kind: 'an answer with files, evidence and the ask it answered', stored: { role: 'assistant', text: '정리했어요.', asked: '정리해줘', files: [{ name: '물주기.xlsx', href: 'engram-artifact:x' }], evidence: { checks: [], grounding: { status: 'pass', basis: 'b' }, sources: [] }, at: at(9) }, read: { role: 'assistant', text: '정리했어요.', asked: '정리해줘', files: [{ name: '물주기.xlsx', href: 'engram-artifact:x' }], evidence: { checks: [], grounding: { status: 'pass', basis: 'b' }, sources: [] }, at: at(9) } },
  { kind: 'an aside, a scheduled turn and attachments', stored: { role: 'user', text: '', attachments: ['a.png'], aside: true, scheduled: true, at: at(10) }, read: { role: 'user', text: '', attachments: ['a.png'], aside: true, scheduled: true, at: at(10) } },
  { kind: 'a teammate turn with mentions', stored: { role: 'assistant', text: '하린이 찾아왔어요.', by: { id: 'b1', name: '하린', extra: 1 }, mentions: ['하린'], at: at(11) }, read: { role: 'assistant', text: '하린이 찾아왔어요.', by: { id: 'b1', name: '하린' }, mentions: ['하린'], at: at(11) } },
  { kind: 'malformed speaker, mentions and options', stored: { role: 'assistant', text: '네.', by: 'x', mentions: [1], options: 'a', at: at(12) }, read: { role: 'assistant', text: '네.', at: at(12) } },
  { kind: 'an error line', stored: { role: 'assistant', text: '연결이 끊겼어요.', error: true, errorKind: 'network', provider: 'Claude', at: at(13) }, read: { role: 'assistant', text: '연결이 끊겼어요.', error: true, errorKind: 'network', provider: 'Claude', at: at(13) } },
  { kind: 'a person\'s message that starts like a question row', stored: { role: 'user', text: 'ASK: {"question":"x"}', at: at(14) }, read: { role: 'user', text: 'ASK: {"question":"x"}', at: at(14) } },
  { kind: 'a row of another role', stored: { role: 'system', text: 'x', at: at(15) }, read: null },
  { kind: 'words an older version stored with a file note', stored: { role: 'user', text: '이 도면 치수 맞아?\n\nAttached: 도면.pdf', attachments: [PLAN], at: at(16) }, read: { role: 'user', text: '이 도면 치수 맞아?', attachments: [PLAN], at: at(16) } },
  { kind: 'a file an older version stored as its note alone', stored: { role: 'user', text: 'Attached: 도면.pdf', attachments: [PLAN], at: at(17) }, read: { role: 'user', text: '', attachments: [PLAN], at: at(17) } },
  { kind: 'words that name a file and are marked as typed', stored: { role: 'user', text: 'Attached: 도면.pdf', attachments: [PLAN], typed: true, at: at(18) }, read: { role: 'user', text: 'Attached: 도면.pdf', attachments: [PLAN], typed: true, at: at(18) } },
]

async function storedBot(lines: string) {
  const paths = await initVault(await tmpVaultRoot('stored-turns'), { git: false })
  const bot = await createBot(paths, { name: '모아' })
  const file = join(paths.cache, 'bot-chats', `${bot.id}.jsonl`)
  await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
  await writeFile(file, lines)
  return { paths, bot, file }
}

it.each(KINDS)('every reader shows $kind in its readable shape', async ({ stored, read }) => {
  const raw = `${JSON.stringify(stored)}\n{not json\n`
  const { paths, bot, file } = await storedBot(raw)
  expect(await readBotTranscript(paths, bot.id)).toEqual(read ? [{ ...read, id: 'r0' }] : [])
  expect(await readBotTranscriptPage(paths, bot.id, 0)).toEqual(read ? [{ ...read, id: 'r0' }] : [])
  expect(await readFile(file, 'utf8')).toBe(raw)
})

it('the list line, the room rows and the last-turn preview read a stored question as its question', async () => {
  const raw = KINDS.map(one => JSON.stringify(one.stored)).join('\n') + '\n' + JSON.stringify(KINDS[3]!.stored) + '\n'
  const { paths, bot, file } = await storedBot(raw)
  const turns = await readBotTranscript(paths, bot.id)
  expect(turns.filter(turn => turn.role === 'assistant').map(turn => turn.text).join('\n')).not.toMatch(/ASK: \{|OPTIONS: |```replies/)
  expect(turns.at(-1)).toMatchObject({ text: '어느 화분이요?', options: ['거실 고무나무', '창가 허브'] })
  expect(await readLastBotTurn(paths, bot.id)).toMatchObject({ text: '어느 화분이요?', options: ['거실 고무나무', '창가 허브'] })
  const row = listRows({ bots: [{ id: bot.id, name: bot.name, createdAt: bot.createdAt, turns }], friends: [], circle: [], working: [], seen: {}, since: at(0) }).people[0]!.rows[0]!
  expect(row.line).toBe('어느 화분이요?')
  expect(await readFile(file, 'utf8')).toBe(raw)
})

it('only a question the bot asked shows choices; a suggestion block on an answer never does', async () => {
  const raw = KINDS.map(one => JSON.stringify(one.stored)).join('\n') + '\n'
  const { paths, bot } = await storedBot(raw)
  const choices = (await readBotTranscript(paths, bot.id)).filter(turn => turn.options).map(turn => turn.text)
  expect(choices).toEqual(['어느 화분이요?', 'Which pot first?', '누구한테 맡길까요?'])
})

it('the list line skips an error line the way it skips progress', () => {
  const turns = [KINDS[1]!.read, KINDS[13]!.read, KINDS[2]!.read] as never
  expect(listRows({ bots: [{ id: 'b', name: 'b', createdAt: at(0), turns }], friends: [], circle: [], working: [], seen: {}, since: at(0) }).people[0]!.rows[0]!.line).toBe('흙이 마르면 주세요.')
})

it.each(['도면.pdf', 'Attached: 도면.pdf', '이대로 적어 줘\n\nAttached: 도면.pdf', ''])('what the person typed beside a file comes back as typed, also after its row is rewritten: %j', async text => {
  const { paths, bot } = await storedBot('')
  await appendBotTurn(paths, bot.id, { role: 'user', text, attachments: [PLAN], at: at(0), key: 'k', inbox: 'i-1' })
  const first = (await readBotTranscript(paths, bot.id)).at(-1)!
  expect(first).toMatchObject({ text, attachments: [PLAN] })
  const rest = { ...first }
  delete rest.inbox
  await replaceBotTurn(paths, bot.id, 'k', rest)
  const turns = await readBotTranscript(paths, bot.id)
  expect(turns.map(turn => turn.text)).toEqual([text])
  const row = listRows({ bots: [{ id: bot.id, name: bot.name, createdAt: bot.createdAt, turns }], friends: [], circle: [], working: [], seen: {}, since: at(0) }).people[0]!.rows[0]!
  expect(row.line).toBe(text.split('\n')[0] || '도면.pdf')
})
