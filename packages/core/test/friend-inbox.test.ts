import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { tmpVaultRoot } from './helpers.js'
import { ackInbox, answerDraft, dropInbox, endInbox, identity, INBOX_MS, INBOX_OPEN, keepInbox, openBody, readInbox, sealBody, unacked, wireBytes, type Identity, type InboxEntry, type VaultPaths } from '../src/index.js'
import { keyOf } from './relay-contract.js'

const vault = async () => ({ cache: join(await tmpVaultRoot('inbox'), '.engram') } as unknown as VaultPaths)
const asked = (id: string, from = 'gaon', at = 1_000): InboxEntry => ({ from, id, at, state: 'received', question: `벽지 ${id}번 색 정했어?` })

it('one question is kept once by sender and id: the same id again returns the stored entry, and only a received one can end, once', async () => {
  const paths = await vault()
  expect(await keepInbox(paths, asked('q1'), 5_000)).toMatchObject({ id: 'q1', state: 'received' })
  expect(await keepInbox(paths, { ...asked('q1'), question: '다른 말' }, 6_000)).toMatchObject({ question: '벽지 q1번 색 정했어?' })
  expect(await keepInbox(paths, asked('q1', 'nabi'), 6_000)).toMatchObject({ from: 'nabi' })
  expect(await endInbox(paths, 'gaon', 'q1', { answer: '연회색으로 정했어요.' })).toMatchObject({ state: 'answered', answer: '연회색으로 정했어요.' })
  expect(await endInbox(paths, 'gaon', 'q1', { refused: 'no_answer' })).toBeUndefined()
  expect(await keepInbox(paths, asked('q1'), 9_000)).toMatchObject({ state: 'answered' })
  expect((await readInbox(paths)).length).toBe(2)
})

it('an answer is sent again until its ack, then kept until the deadline of the question and dropped; a removed friend takes its entries with it', async () => {
  const paths = await vault()
  await keepInbox(paths, asked('q1'), 1_000)
  await endInbox(paths, 'gaon', 'q1', { refused: 'declined' })
  expect(unacked(await readInbox(paths), 'gaon').map(one => one.id)).toEqual(['q1'])
  expect(answerDraft((await readInbox(paths))[0]!, 3_000)).toMatchObject({ id: 'a:q1', re: 'q1', to: 'gaon', kind: 'answer', ttl: INBOX_MS, body: JSON.stringify({ refused: 'declined' }) })
  await ackInbox(paths, 'gaon', 'q1')
  expect(unacked(await readInbox(paths), 'gaon')).toEqual([])
  await keepInbox(paths, asked('q2'), 1_000 + INBOX_MS)
  expect((await readInbox(paths)).map(one => one.id)).toEqual(['q1', 'q2'])
  await keepInbox(paths, asked('q3'), 1_001 + INBOX_MS)
  expect((await readInbox(paths)).map(one => one.id)).toEqual(['q2', 'q3'])
  await keepInbox(paths, asked('x', 'nabi'), 1)
  await dropInbox(paths, 'gaon')
  expect((await readInbox(paths)).map(one => one.from)).toEqual(['nabi'])
})

it('past the open cap a new question from that sender is kept as refused for the rate', async () => {
  const paths = await vault()
  for (let n = 0; n < INBOX_OPEN; n++) await keepInbox(paths, asked(`o${n}`), 1)
  expect(await keepInbox(paths, asked('over'), 1)).toMatchObject({ state: 'refused', reason: 'rate' })
  expect(await keepInbox(paths, asked('other', 'nabi'), 1)).toMatchObject({ state: 'received' })
})

it('a finished question the asker has not acknowledged is never forgotten by count, so a retry of it returns the stored answer until its own deadline passes', async () => {
  const paths = await vault()
  await keepInbox(paths, asked('first'), 1_000)
  await endInbox(paths, 'gaon', 'first', { answer: '화요일에 와요.' })
  for (let n = 0; n < 1_000; n++) await keepInbox(paths, { ...asked(`m${n}`), state: 'refused', reason: 'hidden' }, 3_000)
  expect(await keepInbox(paths, asked('first'), 4_000)).toMatchObject({ state: 'answered', answer: '화요일에 와요.' })
  expect(unacked(await readInbox(paths), 'gaon')).toHaveLength(1_001)
  await keepInbox(paths, asked('late', 'nabi', 1_000 + INBOX_MS), 1_000 + INBOX_MS)
  expect((await readInbox(paths)).filter(one => one.from === 'gaon')).toHaveLength(1_001)
  await keepInbox(paths, asked('later', 'nabi', 1_001 + INBOX_MS), 1_001 + INBOX_MS)
  expect((await readInbox(paths)).map(one => one.id)).toEqual(['late', 'later'])
})

it('an inbox file that is not JSON reads as empty, is copied aside before the first write, and records it does not know are kept', async () => {
  const paths = await vault()
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'friend-inbox.json'), '{ broken')
  expect(await readInbox(paths)).toEqual([])
  await keepInbox(paths, asked('q1'), 1)
  expect((await readdir(paths.cache)).some(name => name.startsWith('friend-inbox.json.corrupt-'))).toBe(true)
  await writeFile(join(paths.cache, 'friend-inbox.json'), JSON.stringify({ entries: [{ later: true }, asked('q1')] }))
  await keepInbox(paths, asked('q2'), 1)
  expect(JSON.parse(await readFile(join(paths.cache, 'friend-inbox.json'), 'utf8')).entries[0]).toEqual({ later: true })
})

it('a sealed body opens only for the peer it was sealed to, from the peer that sealed it, untouched, and the box key is the same each time the key is read', async () => {
  const one = await keyOf(), two = await keyOf(), three = await keyOf()
  const shut = sealBody(one, two.box, two.id, '창고 비밀번호 바뀌었어')!
  expect(shut).not.toContain('창고')
  expect(openBody(two, one.box, one.id, shut)).toBe('창고 비밀번호 바뀌었어')
  expect(openBody(three, one.box, one.id, shut)).toBeUndefined()
  expect(openBody(two, three.box, three.id, shut)).toBeUndefined()
  const [iv, tag, data] = shut.split('.')
  const bytes = Buffer.from(data!, 'base64url')
  bytes[bytes.length - 1]! ^= 1
  expect(openBody(two, one.box, one.id, [iv, tag, bytes.toString('base64url')].join('.'))).toBeUndefined()
  expect(openBody(two, one.box, one.id, 'not sealed')).toBeUndefined()
  expect(sealBody(one, 'not a key', two.id, '아무거나')).toBeUndefined()
  expect(sealBody(one, two.box, two.id, '같은 말')).not.toBe(sealBody(one, two.box, two.id, '같은 말'))
  const kept = new Map<string, string>(), store = { get: async (key: string) => kept.get(key), set: async (key: string, value: string) => { kept.set(key, value) }, delete: async () => {} }
  const first = await identity(store, true) as Identity, again = await identity(store, false) as Identity
  expect(again.box).toBe(first.box)
  expect(openBody(again, one.box, one.id, sealBody(one, first.box, first.id, '다시 읽어도 열려요')!)).toBe('다시 읽어도 열려요')
})

it('the wire size of a body is its own bytes on a private relay and exactly the sealed length otherwise, for empty, odd-length, multibyte and megabyte bodies', async () => {
  const one = await keyOf(), two = await keyOf()
  for (const body of ['', 'a', 'ab', '가나다라마바사', 'x'.repeat(1_000_001), '창'.repeat(333_334)]) {
    expect(wireBytes(body, true)).toBe(Buffer.byteLength(body))
    expect(wireBytes(body, false)).toBe(Buffer.byteLength(sealBody(one, two.box, two.id, body)!))
  }
})
