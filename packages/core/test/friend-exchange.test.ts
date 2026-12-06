import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { appendExchange, createBot, dropExchanges, guard, identity, initVault, keepFriend, localDay, PERSON_MEMORY, RATE_DAY, RATE_MINUTE, readExchanges, recordFacts, sharedWith, TEAM_MEMORY, type Friend, type FriendSecrets } from '../src/index.js'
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

it('the guards are tried in order: active now, then the rate, then the size, then a scope', () => {
  const long = 'ㄱ'.repeat(8_001), full = Array.from({ length: RATE_MINUTE }, () => now.getTime() - 1_000)
  expect(guard(undefined, long, now, full)).toBe('removed')
  expect(guard(friend({ status: 'pending' }), long, now, full)).toBe('removed')
  expect(guard(friend({ status: 'blocked', scopes: [] }), long, now, full)).toBe('blocked')
  expect(guard(friend({ scopes: [] }), long, now, full)).toBe('rate')
  expect(guard(friend({ scopes: [] }), long, now, [])).toBe('too_long')
  expect(guard(friend({ scopes: [] }), '의자 다 됐어?', now, [])).toBe('not_shared')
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
  const shared = await sharedWith(paths, kept, [], now)
  expect(shared).toContain('의자 다리 네 개 깎기 끝')
  expect(shared).toContain('사포 (마감 담당)')
  for (const absent of ['화분', '견적.xlsx', '/Users/sodam', 'hinoki77', '비밀 메모']) expect(shared).not.toContain(absent)
  expect(await sharedWith(paths, { ...kept, scopes: [] }, [], now)).toBe('')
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
