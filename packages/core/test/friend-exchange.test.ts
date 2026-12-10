import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { appendExchange, isOpen, createBot, dropExchanges, dropOutbox, fileGuard, expireOutbox, OUTBOX_MS, OUTBOX_OPEN, queueOutbox, readOutbox, resendOutbox, sendable, settleOutbox, guard, identity, initVault, keepFriend, localDay, PERSON_MEMORY, RATE_DAY, RATE_MINUTE, readExchanges, recordFacts, sharedFor, TEAM_MEMORY, type Friend, type FriendSecrets } from '../src/index.js'
import { updateBot } from '../src/bots.js'
import { tmpVaultRoot } from './helpers.js'

const keyOf = async () => {
  const kept = new Map<string, string>()
  const store: FriendSecrets = { get: async key => kept.get(key), set: async (key, value) => { kept.set(key, value) }, delete: async key => { kept.delete(key) } }
  const made = await identity(store, true)
  if (!made || made === 'no_secure_storage') throw new Error('no key')
  return made.key
}
const now = new Date(2026, 11, 7, 10, 0)
const friend = (over: Partial<Friend> = {}): Friend => ({ id: 'a', key: 'k', name: '대패', bot: '대패', owner: '누리', status: 'active', scopes: ['work'], addedAt: now.toISOString(), ...over })

it('the guards are tried in order: active now, then the rate, then the size; scopes never refuse a question', () => {
  const long = 'ㄱ'.repeat(8_001), full = Array.from({ length: RATE_MINUTE }, () => now.getTime() - 1_000)
  expect(guard(undefined, long, now, full)).toBe('removed')
  expect(guard(friend({ status: 'pending' }), long, now, full)).toBe('removed')
  expect(guard(friend({ status: 'blocked', scopes: [] }), long, now, full)).toBe('blocked')
  expect(guard(friend({ scopes: [] }), long, now, full)).toBe('rate')
  expect(guard(friend({ scopes: [] }), long, now, [])).toBe('too_long')
  expect(guard(friend({ scopes: [] }), '의자 다 됐어?', now, [])).toBeUndefined()
  expect(guard(friend(), '의자 다 됐어?', now, [])).toBeUndefined()
})

it('the eleventh question in a minute and the two-hundred-and-first in a day are refused, and a new day starts again', () => {
  const ten = Array.from({ length: RATE_MINUTE }, (_, n) => now.getTime() - n * 5_000)
  expect(guard(friend(), '하나 더', now, ten.slice(1))).toBeUndefined()
  expect(guard(friend(), '하나 더', now, ten)).toBe('rate')
  expect(guard(friend(), '하나 더', new Date(now.getTime() + 61_000), ten)).toBeUndefined()
  const day = { date: localDay(now), asked: RATE_DAY }
  expect(guard(friend({ day: { ...day, asked: RATE_DAY - 1 } }), '하나 더', now, [])).toBeUndefined()
  expect(guard(friend({ day }), '하나 더', now, [])).toBe('rate')
  expect(guard(friend({ day }), '하나 더', new Date(2026, 11, 8, 0, 5), [])).toBeUndefined()
})

it('what is shared holds the finished work and the live team lines and nothing personal, whatever the team lines hold', async () => {
  const paths = await initVault(await tmpVaultRoot('friend-shared'), { git: false })
  await createBot(paths, { name: '톱밥', purpose: '공방 운영 비서, 비밀 메모 담당' })
  await updateBot(paths, (await createBot(paths, { name: '사포' })).id, { label: '마감 담당' })
  await recordFacts(paths, TEAM_MEMORY, [{ text: '의자 다리 네 개 깎기 끝', kind: 'done' }, { text: '/Users/sodam/공방/견적.xlsx 정리 끝 password: hinoki77', kind: 'done' }], now)
  await recordFacts(paths, PERSON_MEMORY, ['공방 열쇠는 화분 밑'], now)
  const kept = await keepFriend(paths, { key: await keyOf(), bot: '대패', owner: '누리' }, 'active') as Friend
  const { open: shared } = await sharedFor(paths, kept, [], now)
  expect(shared).toContain('의자 다리 네 개 깎기 끝')
  expect(shared).toContain('사포 (마감 담당)')
  for (const absent of ['화분', '견적.xlsx', '/Users/sodam', 'hinoki77', '비밀 메모']) expect(shared).not.toContain(absent)
  expect(await sharedFor(paths, { ...kept, scopes: [] }, [], now)).toEqual({ open: '', used: [], gated: [] })
})

it('one exchange is one log line with secrets redacted, a bad line is skipped on read and kept, and a delete takes no copy', async () => {
  const paths = await initVault(await tmpVaultRoot('friend-log'), { git: false })
  await appendExchange(paths, { at: now.toISOString(), friend: 'a', name: '대패', direction: 'answered', question: '열쇠 비밀번호: 4321 맞아?', answer: 'x'.repeat(3_000), state: 'answered' })
  await appendFile(join(paths.cache, 'friend-log.jsonl'), 'not json\n')
  await appendExchange(paths, { at: now.toISOString(), friend: 'b', name: '끌', direction: 'asked', question: '대패질 끝났어?', state: 'declined' })
  const lines = await readExchanges(paths)
  expect(lines.map(one => one.name)).toEqual(['대패', '끌'])
  expect(lines[0]!.question).not.toContain('4321')
  expect(lines[0]!.answer).toHaveLength(2_000)
  expect(await dropExchanges(paths, 'a')).toBe(1)
  expect(await readFile(join(paths.cache, 'friend-log.jsonl'), 'utf8')).toContain('not json')
  expect((await readExchanges(paths)).map(one => one.name)).toEqual(['끌'])
  expect(await dropExchanges(paths)).toBe(2)
  expect(await readFile(join(paths.cache, 'friend-log.jsonl'), 'utf8')).toBe('')
})

it('the outbox keeps entries in the order queued, settles one id once, marks open entries undelivered a week after they were queued, refuses the fifty-first open one for a friend, and resend queues the undelivered again', async () => {
  const paths = { cache: join(await tmpVaultRoot('outbox'), '.engram') } as unknown as import('../src/index.js').VaultPaths
  const at = new Date(2026, 11, 7, 9, 0)
  const ask = (id: string, friend = 'nuri') => queueOutbox(paths, { id, friend, text: `선반 ${id}개 언제 돼?`, from: 'bot', thread: 'bot-b1' }, at)
  for (const id of ['1', '2', '3']) await ask(id)
  await ask('x', 'boram')
  expect(sendable(await readOutbox(paths), 'nuri', false).map(one => one.id)).toEqual(['1', '2', '3'])
  expect(await settleOutbox(paths, '1', { state: 'sent' })).toMatchObject({ state: 'sent' })
  expect(sendable(await readOutbox(paths), 'nuri', true).map(one => one.id)).toEqual(['1', '2', '3'])
  expect(await settleOutbox(paths, '1', { state: 'answered', answer: '목요일에 끝나요.' })).toMatchObject({ state: 'answered' })
  expect(await settleOutbox(paths, '1', { state: 'answered', answer: '다시' })).toBeUndefined()
  expect(sendable(await readOutbox(paths), 'nuri', true).map(one => one.id)).toEqual(['2', '3'])
  expect(OUTBOX_MS).toBe(7 * 86_400_000)
  expect((await expireOutbox(paths, new Date(at.getTime() + OUTBOX_MS - 1), async () => {})).length).toBe(0)
  expect((await expireOutbox(paths, new Date(at.getTime() + OUTBOX_MS), async () => {})).map(one => one.id)).toEqual(['2', '3', 'x'])
  for (let n = 0; n < OUTBOX_OPEN; n++) expect(await ask(`more-${n}`)).toHaveProperty('id')
  expect(await ask('too-many')).toHaveProperty('refused')
  expect(await resendOutbox(paths, 'nuri', at)).toBe(2)
  expect((await readOutbox(paths)).filter(one => one.friend === 'nuri' && one.state === 'queued').map(one => one.id).slice(0, 2)).toEqual(['2', '3'])
  await dropOutbox(paths, entry => entry.friend === 'boram')
  expect((await readOutbox(paths)).some(one => one.friend === 'boram')).toBe(true)
  await settleOutbox(paths, 'x', { state: 'queued' })
  expect((await readOutbox(paths)).find(one => one.id === 'x')!.state).toBe('undelivered')
})

it('resend queues every undelivered message again under its own id and at a fresh time, so one the friend already took keeps its id for the far side to know it', async () => {
  const paths = { cache: join(await tmpVaultRoot('outbox'), '.engram') } as unknown as import('../src/index.js').VaultPaths
  const at = new Date(2026, 3, 2, 14, 30), later = new Date(at.getTime() + OUTBOX_MS + 5_000)
  for (const id of ['took', 'never']) await queueOutbox(paths, { id, friend: 'hana', text: `화분 ${id} 분갈이 했어?`, from: 'person', thread: 'friend-hana' }, at)
  await settleOutbox(paths, 'took', { state: 'sent' })
  const openWhileRecorded: boolean[] = []
  expect((await expireOutbox(paths, new Date(at.getTime() + OUTBOX_MS), async gone => { openWhileRecorded.push(isOpen((await readOutbox(paths)).find(one => one.id === gone.id)!)) })).map(one => one.id)).toEqual(['took', 'never'])
  expect(openWhileRecorded).toEqual([true, true])
  expect(await resendOutbox(paths, 'hana', later)).toBe(2)
  expect(sendable(await readOutbox(paths), 'hana', false).map(one => [one.id, one.at])).toEqual([['took', later.toISOString()], ['never', later.toISOString()]])
})

it('an outbox file that is not JSON reads as empty and is copied before the first write over it', async () => {
  const paths = { cache: join(await tmpVaultRoot('outbox'), '.engram') } as unknown as import('../src/index.js').VaultPaths
  const { mkdir, readdir, writeFile } = await import('node:fs/promises')
  await mkdir(paths.cache, { recursive: true })
  await writeFile(join(paths.cache, 'friend-outbox.json'), '{ not json')
  expect(await readOutbox(paths)).toEqual([])
  await queueOutbox(paths, { id: 'a', friend: 'nuri', text: '대패 날 갈았어?', from: 'person', thread: 'friend-1' }, new Date())
  expect((await readdir(paths.cache)).some(name => name.startsWith('friend-outbox.json.corrupt-'))).toBe(true)
})

it('files from a friend are refused as a whole past three a message, 512 KB each, 1 MB together, 20 MB a day, or a name or kind the attachment check refuses', () => {
  const ok = (name: string) => /^[^/\\]+\.(txt|png)$/.test(name) ? null : 'bad'
  const kb = (n: number) => n * 1024
  const at = new Date(2026, 11, 7, 9, 0)
  expect(fileGuard({}, [], at, ok)).toBeUndefined()
  expect(fileGuard({}, [{ name: '치수.txt', size: kb(400) }], at, ok)).toBeUndefined()
  expect(fileGuard({}, Array.from({ length: 4 }, (_, n) => ({ name: `${n}.txt`, size: 10 })), at, ok)).toBe('file_refused')
  expect(fileGuard({}, [{ name: '큰도면.png', size: kb(600) }], at, ok)).toBe('file_refused')
  expect(fileGuard({}, [{ name: 'a.txt', size: kb(380) }, { name: 'b.txt', size: kb(380) }, { name: 'c.txt', size: kb(380) }], at, ok)).toBe('file_refused')
  expect(fileGuard({ day: { date: localDay(at), asked: 3, bytes: 20 * 1024 * 1024 - kb(10) } }, [{ name: 'a.txt', size: kb(11) }], at, ok)).toBe('file_refused')
  expect(fileGuard({ day: { date: '2026-12-06', asked: 3, bytes: 20 * 1024 * 1024 } }, [{ name: 'a.txt', size: kb(11) }], at, ok)).toBeUndefined()
  expect(fileGuard({}, [{ name: '../열쇠.txt', size: 5 }], at, ok)).toBe('file_refused')
  expect(fileGuard({}, [{ name: '실행.exe', size: 5 }], at, ok)).toBe('file_refused')
  const seen: string[] = []
  expect(fileGuard({}, [{ name: 'a.txt', size: kb(600) }], at, name => { seen.push(name); return null })).toBe('file_refused')
  expect(seen).toEqual([])
})
