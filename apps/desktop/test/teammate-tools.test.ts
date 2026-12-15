import { mkdir, mkdtemp } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createBot, initVault, loadBots, memberTask, teammateOf, voiceOf, withVoice, type TeamMember } from 'core'
import { contextText } from 'core/src/prompt'
import { updateBot } from 'core/src/bots'
import { expect, it } from 'vitest'
import { teammateSettingsTool } from '../src/main/teammate-tools.js'

it('changes a teammate\'s instructions and notifications from chat, for itself or a named teammate, and nothing else', async () => {
  const dir = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(dir, { recursive: true })
  const paths = await initVault(await mkdtemp(join(dir, 'teammate-tools-')), { git: false })
  const me = await createBot(paths, { name: '지민', purpose: '주간 보고서를 써요.' }), other = await createBot(paths, { name: '서연' })
  let changed = 0
  const tool = teammateSettingsTool(paths, me.id, () => { changed += 1 })
  const bot = async (id: string) => (await loadBots(paths)).find(one => one.id === id)!

  expect(JSON.parse(await tool.run({ instructions: '주간 보고서를 금요일 정오까지 써요.', notify: 'off' }, {} as never) as string)).toEqual({ teammate: '지민', instructions: '주간 보고서를 금요일 정오까지 써요.', notify: 'off' })
  expect(await bot(me.id)).toMatchObject({ name: '지민', purpose: '주간 보고서를 금요일 정오까지 써요.', notify: 'off' })
  expect((await bot(other.id)).notify).toBeUndefined()

  await tool.run({ who: '서연', notify: 'attention' }, {} as never)
  expect(await bot(other.id)).toMatchObject({ name: '서연', notify: 'attention' })
  expect((await bot(me.id)).purpose).toBe('주간 보고서를 금요일 정오까지 써요.')
  expect(changed).toBe(2)

  await expect(tool.run({ who: '도윤', notify: 'off' }, {} as never)).rejects.toThrow(/No teammate/)
  await expect(tool.run({}, {} as never)).rejects.toThrow(/instructions, notify/)
  await expect(tool.run({ notify: 'loud' }, {} as never)).rejects.toThrow(/notify must be/)
  expect(changed).toBe(2)
})

it('standing instructions given from chat reach that teammate\'s next delegated turn, and replacing them keeps the way of speaking the person gave', async () => {
  const dir = fileURLToPath(new URL('../../../tmp/', import.meta.url))
  await mkdir(dir, { recursive: true })
  const paths = await initVault(await mkdtemp(join(dir, 'teammate-standing-')), { git: false })
  const own = await createBot(paths, { name: '봄' }), mate = await createBot(paths, { name: '하람', purpose: withVoice('항공권 담당', '차분하게') })
  await updateBot(paths, mate.id, { label: '항공권 담당' })
  const tool = teammateSettingsTool(paths, own.id, () => undefined)
  expect(JSON.parse(await tool.run({ who: '하람', instructions: '직항편만 보고 수하물 포함 가격으로 비교해요.' }, {} as never) as string)).toEqual({ teammate: '하람', instructions: '직항편만 보고 수하물 포함 가격으로 비교해요.' })
  const saved = (await loadBots(paths)).find(one => one.id === mate.id)!
  expect(voiceOf(saved)).toBe('차분하게')
  const turn = memberTask({ role: '하람', brief: '오사카 왕복 항공권 비교' } as TeamMember, '다음 달 오사카 항공권 알아봐줘', undefined, new Date('2026-12-04T03:00:00.000Z'), await teammateOf(paths, mate.id, ''))
  expect(turn).toContain('How you work: 직항편만 보고 수하물 포함 가격으로 비교해요.')
  expect(turn).toContain('How you put things: 차분하게')
  const room = contextText({ self: { name: saved.name, brief: saved.purpose } })
  expect(room).toContain('Their standing brief for you: 직항편만 보고 수하물 포함 가격으로 비교해요.')
  expect(room).toContain('말투: 차분하게')
  const plain = await createBot(paths, { name: '이든', purpose: '숙소 담당' })
  await updateBot(paths, plain.id, { label: '숙소 담당' })
  expect(memberTask({ role: '이든', brief: '숙소 비교' } as TeamMember, '숙소 알아봐줘', undefined, undefined, await teammateOf(paths, plain.id, ''))).not.toContain('How you work')
  expect(memberTask({ role: 'helper', brief: '오사카 왕복 항공권 비교' } as TeamMember, '다음 달 오사카 항공권 알아봐줘', undefined, new Date('2026-12-04T03:00:00.000Z'))).not.toMatch(/How you work|How you put things/)
  expect(contextText({ self: { name: '이든', brief: (await loadBots(paths)).find(one => one.id === plain.id)!.purpose } })).toBe('Their standing brief for you: 숙소 담당')
})
