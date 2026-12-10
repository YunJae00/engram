import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { tmpVaultRoot } from './helpers.js'
import { ackInbox, answerDraft, dropInbox, endInbox, identity, INBOX_KEPT, INBOX_MS, INBOX_OPEN, keepInbox, openBody, readInbox, sealBody, unacked, wireBytes, type Identity, type InboxEntry, type VaultPaths } from '../src/index.js'
import { keyOf } from './relay-contract.js'

const vault = async () => ({ cache: join(await tmpVaultRoot('inbox'), '.engram') } as unknown as VaultPaths)
const asked = (id: string, from = 'gaon', at = 1_000): InboxEntry => ({ from, id, at, state: 'received', question: `벽지 ${id}번 색 정했어?` })

it('one question is kept once by sender and id: the same id again returns the stored entry, and only a received one can end, once', async () => {
  const paths = await vault()
  expect(await keepInbox(paths, asked('q1'), 5_000)).toMatchObject({ id: 'q1', state: 'received' })
  expect(await keepInbox(paths, { ...asked('q1'), question: '다른 말' }, 6_000)).toMatchObject({ question: '벽지 q1번 색 정했어?' })
  expect(await keepInbox(paths, asked('q1', 'nabi'), 6_000)).toMatchObject({ from: 'nabi' })
  expect(await endInbox(paths, 'gaon', 'q1', { answer: '연회색으로 정했어요.' }, 7_000)).toMatchObject({ state: 'answered', answer: '연회색으로 정했어요.', ended: 7_000 })
  expect(await endInbox(paths, 'gaon', 'q1', { refused: 'no_answer' }, 8_000)).toBeUndefined()
  expect(await keepInbox(paths, asked('q1'), 9_000)).toMatchObject({ state: 'answered' })
  expect((await readInbox(paths)).length).toBe(2)
})

it('an answer is sent again until its ack, then kept a week and dropped; a removed friend takes its entries with it', async () => {
  const paths = await vault()
  await keepInbox(paths, asked('q1'), 1_000)
  await endInbox(paths, 'gaon', 'q1', { refused: 'declined' }, 2_000)
  expect(unacked(await readInbox(paths), 'gaon').map(one => one.id)).toEqual(['q1'])
  expect(answerDraft((await readInbox(paths))[0]!, 3_000)).toMatchObject({ id: 'a:q1', re: 'q1', to: 'gaon', kind: 'answer', ttl: INBOX_MS, body: JSON.stringify({ refused: 'declined' }) })
  await ackInbox(paths, 'gaon', 'q1')
  expect(unacked(await readInbox(paths), 'gaon')).toEqual([])
  await keepInbox(paths, asked('q2'), 2_000 + INBOX_MS - 1)
  expect((await readInbox(paths)).map(one => one.id)).toEqual(['q1', 'q2'])
  await keepInbox(paths, asked('q3'), 2_000 + INBOX_MS)
  expect((await readInbox(paths)).map(one => one.id)).toEqual(['q2', 'q3'])
  await keepInbox(paths, asked('x', 'nabi'), 1)
  await dropInbox(paths, 'gaon')
  expect((await readInbox(paths)).map(one => one.from)).toEqual(['nabi'])
})

it('past the open cap a new question from that sender is kept as refused for the rate, and past the kept cap the oldest finished ones go first', async () => {
  const paths = await vault()
  for (let n = 0; n < INBOX_OPEN; n++) await keepInbox(paths, asked(`o${n}`), 1)
  expect(await keepInbox(paths, asked('over'), 1)).toMatchObject({ state: 'refused', reason: 'rate' })
  expect(await keepInbox(paths, asked('other', 'nabi'), 1)).toMatchObject({ state: 'received' })
  for (let n = 0; n < INBOX_OPEN; n++) await endInbox(paths, 'gaon', `o${n}`, { answer: '네' }, 2)
  for (let n = 0; n < INBOX_KEPT; n++) await keepInbox(paths, { ...asked(`k${n}`), state: 'refused', reason: 'rate' }, 3)
  const kept = (await readInbox(paths)).filter(one => one.from === 'gaon')
  expect(kept).toHaveLength(INBOX_KEPT)
  expect(kept[0]!.id).toBe('k0')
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
  expect(openBody(two, one.box, one.id, [iv, tag, `${data!.slice(0, -2)}AA`].join('.'))).toBeUndefined()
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
