import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listRows } from '../../../packages/core/src/list-rows.js'
import { botChannel, createBotThreads } from '../src/renderer/src/lib/botThreads.js'

const SRC = join(__dirname, '../src/renderer/src')
const rows = (working: string[]) => listRows({ bots: ['a', 'b', 'c'].map(id => ({ id, name: id, createdAt: `2026-01-0${id === 'a' ? 1 : id === 'b' ? 2 : 3}`, turns: [] })), friends: [], circle: [], working, seen: {}, since: '' }).people[0]!.rows

describe('bot activity', () => {
  it('each bot in the list is working or not on its own, from the lanes the app is answering in', () => {
    expect(rows(['b']).map(row => [row.room, row.working])).toEqual([['a', false], ['b', true], ['c', false]])
    expect(rows([]).every(row => !row.working)).toBe(true)
    expect(readFileSync(join(__dirname, '../src/main/ipc.ts'), 'utf8')).toMatch(/'rooms:list'[^\n]*\[\.\.\.answering, \.\.\.tasks\.activeChannels\(\)\][^\n]*lane\.startsWith\('bot-'\)/)
  })

  it('a room is busy while it works, and a failure, retry, completion or stop sets it back', () => {
    const store = createBotThreads(null)
    for (const id of ['a', 'b']) store.begin(id, 'Work')
    store.fail('b', 'Connection failed')
    expect([store.thread('a').busy, store.thread('b').busy]).toEqual([true, false])
    expect(store.thread('b').messages.at(-1)?.error).toBeTruthy()
    store.begin('b', 'Retry')
    expect(store.thread('b').busy).toBe(true)
    store.handleEvent({ type: 'chat:done', channel: botChannel('b'), text: 'Done' })
    expect(store.thread('b').busy).toBe(false)
    store.stop('a', 'Stopped')
    expect(store.thread('a').busy).toBe(false)
  })

  it('the list reloads on finished turns and work changes, not on tokens, drafts or tool steps', () => {
    const list = readFileSync(join(SRC, 'list/ListWindow.tsx'), 'utf8')
    const reload = /const RELOAD_ON = new Set<EngramEvent\['type'\]>\(\[([^\]]*)\]\)/.exec(list)![1]!
    const types = [...reload.matchAll(/'([\w:]+)'/g)].map(match => match[1])
    expect(types).toEqual(expect.arrayContaining(['chat:done', 'chat:error', 'bot:working', 'room:changed']))
    for (const quiet of ['chat:token', 'bot:step']) expect(types).not.toContain(quiet)
  })
})
