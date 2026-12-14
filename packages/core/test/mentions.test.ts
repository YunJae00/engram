import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { conversation, historyFor } from '../src/agent-history.js'
import { createBot, readBotTranscript, type Bot } from '../src/bots.js'
import { CALLED_IN_MAX } from '../src/delegated-tasks.js'
import { calledIn, calledInTools, mentionRoster, mentions } from '../src/mentions.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const bot = (id: string, name: string, more: Partial<Bot> = {}): Bot => ({ id, name, purpose: '', createdAt: '', updatedAt: '', ...more }) as Bot
const team = [bot('room', '본부'), bot('d', '다온'), bot('dh', '다온희'), bot('h', '한결'), bot('r', 'River'), bot('x', '숨김', { hidden: true }), bot('u', 'New bot')]
const roster = mentionRoster(team, 'room')

describe('mentions read syntax, not wording', () => {
  it('takes the roster name an @ starts, whatever follows it', () => {
    expect(mentions('@다온한테 꽃 시세 물어봐', roster)).toEqual(['d'])
    expect(mentions('@다온희 말고 @다온 불러', roster)).toEqual(['dh', 'd'])
    expect(mentions('@한결, @다온 둘 다', roster)).toEqual(['h', 'd'])
  })

  it('ignores an @ inside a word or an address, an unknown name, a repeat, the room, a hidden or untitled bot', () => {
    expect(mentions('메일은 haneul@다온.kr 로 보내', roster)).toEqual([])
    expect(mentions('a@다온 요청', roster)).toEqual([])
    expect(mentions('@누구 있어?', roster)).toEqual([])
    expect(mentions('@다온 @다온 두 번', roster)).toEqual(['d'])
    expect(mentions('@본부 @숨김 @New bot', roster)).toEqual([])
  })

  it('matches Latin names in any case and Hangul in either Unicode form', () => {
    expect(mentions('(@river) 배차표 봐줘', roster)).toEqual(['r'])
    expect(mentions('@다온'.normalize('NFD') + ' 안녕', roster)).toEqual(['d'])
  })

  it('calls in at most three, in order of first appearance', () => {
    expect(calledIn('@한결 @River @다온 @다온희 같이', team, 'room').map(one => one.id)).toEqual(['h', 'r', 'd'])
    expect(CALLED_IN_MAX).toBe(3)
  })

  it('leaves a called-in bot only reading tools', () => {
    const names = ['search_web', 'open_page', 'read_pages', 'file_read', 'find_files', 'search_memory', 'ask_person', 'assign', 'steer', 'stop', 'team', 'schedule', 'ask_teammate', 'keep_in_mind', 'file_move', 'file_create_docx', 'press', 'type_text', 'desktop_click', 'send_mail']
    const menu = names.map(name => ({ name, effect: 'read', description: '', argsSchema: {}, run: async () => '' }) as AgentTool)
    expect(calledInTools(menu).map(tool => tool.name)).toEqual(['search_web', 'open_page', 'read_pages', 'file_read', 'find_files', 'search_memory'])
  })
})

describe('who spoke', () => {
  it('a stored turn with a bad speaker or mention list still reads, without that field', async () => {
    const paths = await initVault(await tmpVaultRoot('speaker-fields'), { git: false })
    const room = await createBot(paths, { name: '본부' })
    await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
    await writeFile(join(paths.cache, 'bot-chats', `${room.id}.jsonl`), [
      { role: 'user', text: '@다온 꽃 들어왔어?', at: 'a', mentions: 'x' },
      { role: 'assistant', text: '장미 들어왔어요.', at: 'b', by: 7 },
      { role: 'assistant', text: '수국도 있어요.', at: 'c', by: { id: 'd', name: '다온' }, mentions: ['d'] },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    expect(await readBotTranscript(paths, room.id)).toEqual([
      { id: 'r0', role: 'user', text: '@다온 꽃 들어왔어?', at: 'a' },
      { id: 'r1', role: 'assistant', text: '장미 들어왔어요.', at: 'b' },
      { id: 'r2', role: 'assistant', text: '수국도 있어요.', at: 'c', by: { id: 'd', name: '다온' }, mentions: ['d'] },
    ])
  })

  it('each speaker reads another bot\'s rows as that teammate\'s words, and its own as its own', () => {
    const rows = [
      { role: 'user' as const, text: '@다온 꽃 들어왔어?' },
      { role: 'assistant' as const, text: '장미 들어왔어요.', by: { id: 'd', name: '다온' } },
      { role: 'assistant' as const, text: '배송은 내일이에요.' },
    ]
    const room = conversation(historyFor(rows, 'room')).join('\n')
    expect(room).toContain('다온 (teammate): 장미 들어왔어요.')
    expect(room).toContain('You: 배송은 내일이에요.')
    const daon = conversation(historyFor(rows, 'd', { id: 'room', name: '본부' })).join('\n')
    expect(daon).toContain('You: 장미 들어왔어요.')
    expect(daon).toContain('본부 (teammate): 배송은 내일이에요.')
  })
})
