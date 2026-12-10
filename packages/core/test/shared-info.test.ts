import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fileText, initVault, readShared, shareItem, sharedFor, sharedView, SHARED_ALL_CHARS, SHARED_ITEM_CHARS, SHARED_ITEMS, unshareItem, type Friend } from '../src/index.js'
import { tmpVaultRoot } from './helpers.js'

const now = new Date(2026, 11, 10, 9)
const friend = (id: string, scopes: string[] = []): Friend => ({ id, key: id, name: `bot-${id}`, bot: `bot-${id}`, owner: `owner-${id}`, status: 'active', scopes, addedAt: now.toISOString() }) as unknown as Friend
const vault = async () => initVault(await tmpVaultRoot('shared-info'), { git: false })

it('every cap refuses with its number and leaves the store as it was', async () => {
  const paths = await vault()
  expect(await shareItem(paths, { title: '대패 날', text: 'x'.repeat(SHARED_ITEM_CHARS + 1), to: 'all' }, now)).toEqual({ refused: `One item holds at most ${SHARED_ITEM_CHARS} characters; this has ${SHARED_ITEM_CHARS + 1}.` })
  expect(await shareItem(paths, { title: 'x'.repeat(61), text: '짧은 메모', to: 'all' }, now)).toEqual({ refused: 'A title holds 1 to 60 characters.' })
  for (let at = 0; at < 3; at++) expect('id' in await shareItem(paths, { title: `목재 ${at}`, text: 'y'.repeat(SHARED_ITEM_CHARS), to: 'all' }, now)).toBe(true)
  expect(await shareItem(paths, { title: '하나 더', text: 'z', to: 'all' }, now)).toEqual({ refused: `All items together hold at most ${SHARED_ALL_CHARS} characters; this would make ${SHARED_ALL_CHARS + 1}.` })
  expect((await readShared(paths)).map(one => one.title)).toEqual(['목재 0', '목재 1', '목재 2'])
  const many = await vault()
  for (let at = 0; at < SHARED_ITEMS; at++) await shareItem(many, { title: `칸 ${at}`, text: '.', to: 'all' }, now)
  expect(await shareItem(many, { title: `칸 ${SHARED_ITEMS}`, text: '.', to: 'all' }, now)).toEqual({ refused: `At most ${SHARED_ITEMS} items can be shared.` })
  expect('id' in await shareItem(many, { title: '칸 7', text: '다시 찍은 내용', to: 'all' }, now)).toBe(true)
  expect((await readShared(many)).filter(one => one.title === '칸 7').map(one => one.text)).toEqual(['다시 찍은 내용'])
})

it('a file with no text gives nothing to share, and a text file gives its words', async () => {
  const root = await tmpVaultRoot('shared-file')
  await writeFile(join(root, 'empty.txt'), '   \n')
  await writeFile(join(root, 'plan.md'), '# 다음 달 납품\n선반 두 개')
  expect(await fileText(join(root, 'empty.txt'))).toBeUndefined()
  expect(await fileText(join(root, 'plan.md'))).toBe('# 다음 달 납품\n선반 두 개')
  expect(await fileText(join(root, 'photo.heic'))).toBeUndefined()
})

it('for any items and audiences, a friend sees exactly the open items that cover it, the titles alone of its ask-first ones, and nothing of others', async () => {
  let seed = 7
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const ids = ['a', 'b', 'c', 'd']
  for (let round = 0; round < 12; round++) {
    const paths = await vault()
    const made: { title: string; text: string; to: 'all' | string[]; ask: boolean }[] = []
    for (let at = 0; at < 1 + Math.floor(random() * 8); at++) {
      const to = random() < 0.3 ? 'all' as const : ids.filter(() => random() < 0.4)
      const one = { title: `항목 ${round}-${at}`, text: `내용 ${round}-${at}-${Math.floor(random() * 1e6)}`, to, ask: random() < 0.3 }
      if (Array.isArray(to) && !to.length) continue
      made.push(one)
      await shareItem(paths, { title: one.title, text: one.text, to, ...one.ask ? { ask: true as const } : {} }, now)
    }
    for (const id of ids) {
      const got = await sharedFor(paths, friend(id), [], now)
      const mine = made.filter(one => one.to === 'all' || one.to.includes(id))
      expect(got.used).toEqual(mine.filter(one => !one.ask).map(one => one.title))
      expect(got.gated).toEqual(mine.filter(one => one.ask).map(one => ({ title: one.title })))
      for (const one of made) expect(got.open.includes(one.text), `${id} ${one.title}`).toBe(mine.includes(one) && !one.ask)
    }
  }
})

it('stopping an item for one friend narrows who sees it, from everyone too, and the last one out removes it', async () => {
  const paths = await vault()
  await shareItem(paths, { title: '납품 일정', text: '금요일 오후', to: 'all' }, now)
  expect(await unshareItem(paths, '납품 일정', { drop: ['a'], everyone: ['a', 'b'] })).toMatchObject({ to: ['b'] })
  expect((await sharedFor(paths, friend('a'), [], now)).open).toBe('')
  expect((await sharedFor(paths, friend('b'), [], now)).open).toContain('금요일 오후')
  expect(await unshareItem(paths, '납품 일정', { drop: ['b'], everyone: ['a', 'b'] })).toBe('removed')
  expect(await unshareItem(paths, '납품 일정', undefined)).toBeUndefined()
  expect(await readShared(paths)).toEqual([])
})

it('the read-only view gives titles, first lines and names, and per friend only what covers it', async () => {
  const paths = await vault()
  await shareItem(paths, { title: '견적', text: '의자 한 개 12만 원\n둘째 줄', to: ['a'], ask: true }, now)
  await shareItem(paths, { title: '휴무', text: '월요일', to: 'all' }, now)
  const book = [friend('a', ['work']), friend('b')]
  const at = now.toISOString()
  expect(await sharedView(paths, book)).toEqual({ items: [{ title: '견적', line: '의자 한 개 12만 원', to: ['owner-a(bot-a)'], ask: true, at }, { title: '휴무', line: '월요일', to: null, ask: false, at }] })
  expect(await sharedView(paths, book, book[1])).toEqual({ items: [{ title: '휴무', line: '월요일', to: null, ask: false, at }], work: false, bots: [] })
  expect((await sharedView(paths, [{ ...book[0]!, owner: 'bot-a' }])).items[0]!.to).toEqual(['bot-a'])
})

it('sharing a title again with only new text keeps who it goes to and its ask-first gate, and takes the new date', async () => {
  const paths = await vault(), later = new Date(now.getTime() + 86_400_000)
  await shareItem(paths, { title: '공방 비밀번호 힌트', text: '첫 줄', to: ['a'], ask: true }, now)
  await shareItem(paths, { title: '공방 비밀번호 힌트', text: '바뀐 줄' }, later)
  expect(await readShared(paths)).toMatchObject([{ title: '공방 비밀번호 힌트', text: '바뀐 줄', to: ['a'], ask: true, at: later.toISOString() }])
  await shareItem(paths, { title: '공방 비밀번호 힌트', text: '또 바뀐 줄', to: ['a', 'b'] }, later)
  expect(await readShared(paths)).toMatchObject([{ to: ['a', 'b'], ask: true }])
  await shareItem(paths, { title: '새 소식', text: '처음' }, now)
  expect((await readShared(paths))[1]).toMatchObject({ to: 'all' })
  expect((await readShared(paths))[1]!.ask).toBeUndefined()
})

it('sharing a title again takes every setting the owner gives, true or false, and keeps every one left out', async () => {
  for (const before of [undefined, false, true]) for (const given of [undefined, false, true]) for (const to of [undefined, ['b']]) {
    const paths = await vault()
    await shareItem(paths, { title: '창고 열쇠', text: '처음', to: ['a'], ...before === undefined ? {} : { ask: before } }, now)
    await shareItem(paths, { title: '창고 열쇠', text: '다음', ...given === undefined ? {} : { ask: given }, ...to ? { to } : {} }, now)
    const [item] = await readShared(paths)
    expect(!!item!.ask, `${before} ${given}`).toBe(given ?? !!before)
    expect(item!.to).toEqual(to ?? ['a'])
  }
})
