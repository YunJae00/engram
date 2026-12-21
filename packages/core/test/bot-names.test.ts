import { expect, it } from 'vitest'
import { BOT_NAME_CHARS, cardFor, createBot, initVault, isUntitledBotName, listRows, loadBots, mentionRoster, mentions, recordFacts, renameBot, shownFacts, teamTool, type BotFact } from '../src/index.js'
import { botNameKey, cleanName } from '../src/bot-fields.js'
import { updateBot } from '../src/bots.js'
import { writeJsonFile } from '../src/json-file.js'
import { tmpVaultRoot } from './helpers.js'

const vault = async () => initVault(await tmpVaultRoot('bot-names'), { git: false })
const odd = ['  화분\n\t돌보미  ', `\u0007${'곰'.repeat(BOT_NAME_CHARS + 9)}‮`, 'Plant  carer​', ' 다\u0000온 ']

const ways: Record<string, (paths: Awaited<ReturnType<typeof vault>>, raw: string) => Promise<unknown>> = {
  created: (paths, raw) => createBot(paths, { name: raw }),
  profile: async (paths, raw) => updateBot(paths, (await createBot(paths, { name: 'x' })).id, { name: raw }),
  firstMessage: async (paths, raw) => renameBot(paths, (await createBot(paths, { name: 'x' })).id, raw),
  teamAdd: (paths, raw) => teamTool(paths, () => undefined).run({ add: [{ name: raw, role: '정리' }] }, { task: '' }),
  teamRename: async (paths, raw) => { await createBot(paths, { name: '대표' }); await teamTool(paths, () => undefined).run({ add: [{ name: '하루', role: '정리' }] }, { task: '' }); return teamTool(paths, () => undefined).run({ rename: [{ who: '하루', name: raw }] }, { task: '' }) },
}

it('every way a name is set, from the profile, at creation, by the team tool or by the first message, stores the same cleaned name', async () => {
  for (const raw of odd) {
    const want = cleanName(raw)
    expect(want.length).toBeGreaterThan(0)
    expect([...want].length).toBeLessThanOrEqual(BOT_NAME_CHARS)
    expect(want).not.toMatch(/[\p{Cc}\p{Cf}]|\s{2}|^\s|\s$/u)
    for (const [way, set] of Object.entries(ways)) {
      const paths = await vault()
      await set(paths, raw)
      expect((await loadBots(paths)).at(-1)?.name, way).toBe(want)
    }
  }
})

it('a name another of my bots already has is refused, from the profile and from the team tool, and an empty one too', async () => {
  const paths = await vault(), team = teamTool(paths, () => undefined)
  await createBot(paths, { name: '바다' })
  await team.run({ add: [{ name: '숲', role: '정리' }, { name: '들', role: '정리' }] }, { task: '' })
  const other = (await loadBots(paths)).find(bot => bot.name === '숲')!
  await expect(updateBot(paths, other.id, { name: ' 바다 ' })).rejects.toThrow(/already has that name/)
  await expect(updateBot(paths, other.id, { name: ' \u200b ' })).rejects.toThrow(/needs a name/)
  const said = JSON.parse(await team.run({ rename: [{ who: '숲', name: '들' }] }, { task: '' }) as string) as { changed: boolean; refused: { reason: string }[] }
  expect(said).toMatchObject({ changed: false, refused: [{ reason: expect.stringMatching(/already/) }] })
  expect((await loadBots(paths)).map(bot => bot.name)).toEqual(['바다', '숲', '들'])
  await updateBot(paths, other.id, { name: '숲' })
  expect((await loadBots(paths)).find(bot => bot.id === other.id)?.formerNames).toBeUndefined()
})

it('a teammate renamed in the same call that lists the hand-over rules is shown under the new name in them', async () => {
  const paths = await vault(), team = teamTool(paths, () => undefined)
  await createBot(paths, { name: '대표' })
  await team.run({ add: [{ name: '나래', role: '조사' }, { name: '보라', role: '정리' }], link: [{ from: '나래', to: '보라' }] }, { task: '' })
  const said = JSON.parse(await team.run({ rename: [{ who: '나래', name: '가온' }], links: true }, { task: '' }) as string) as { links: { from: string; to: string }[] }
  expect(said.links).toEqual([expect.objectContaining({ from: '가온', to: '보라' })])
})

it('once renamed, the list row, the @ list and the card a friend sees all read the new name from the one record', async () => {
  const paths = await vault()
  const lead = await createBot(paths, { name: '새 봇' })
  const mate = await createBot(paths, { name: '구름' })
  const rows = async () => listRows({ bots: (await loadBots(paths)).map(bot => ({ id: bot.id, name: bot.name, createdAt: bot.createdAt, turns: [] })), friends: [], circle: [], working: [], seen: {}, since: '' }).people[0]!.rows
  expect(isUntitledBotName((await rows()).find(row => row.room === lead.id)?.name)).toBe(true)
  expect(mentionRoster(await loadBots(paths), mate.id).map(bot => bot.name)).toEqual([])
  await updateBot(paths, lead.id, { name: '  햇살 ' })
  const bots = await loadBots(paths)
  expect((await rows()).map(row => [row.name, isUntitledBotName(row.name)])).toEqual([['햇살', false], ['구름', false]])
  expect(mentionRoster(bots, mate.id).map(bot => bot.name)).toEqual(['햇살'])
  expect(cardFor({ scopes: [] }, bots).bots.map(bot => bot.name)).toEqual(['햇살', '구름'])
  expect(bots.find(bot => bot.id === lead.id)?.formerNames).toEqual(['새 봇'])
})

it('the owner\'s profile shows what the bots keep about the person, newest first, without finished-job lines, at most the asked count', async () => {
  const paths = await vault()
  await recordFacts(paths, '_person', [{ text: '아침엔 커피 대신 보리차를 마셔요.', kind: 'how' }, { text: '주말마다 텃밭을 가꿔요.', kind: 'profile' }])
  expect(await shownFacts(paths, '_person', 5)).toHaveLength(2)
  const at = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString()
  const facts: BotFact[] = [
    { id: 'a', text: '오래된 사실', at: at(1), touchedAt: at(1), kind: 'profile' },
    { id: 'b', text: '끝낸 일', at: at(9), touchedAt: at(9), kind: 'done' },
    { id: 'c', text: '최근 사실', at: at(2), touchedAt: at(8), kind: 'project' },
    { id: 'd', text: '중간 사실', at: at(5), touchedAt: at(5) },
  ]
  await writeJsonFile(`${paths.cache}/bot-memory/_person.json`, { facts, turns: 0 })
  expect(await shownFacts(paths, '_person', 5)).toEqual(['최근 사실', '중간 사실', '오래된 사실'])
  expect(await shownFacts(paths, '_person', 2)).toEqual(['최근 사실', '중간 사실'])
  expect(await shownFacts(paths, 'nobody', 5)).toEqual([])
})

it('no way of setting a name leaves two of my bots with one name, even one that differs only in letter case, and untitled bots may share theirs', async () => {
  const long = '물'.repeat(BOT_NAME_CHARS)
  for (const [way, set] of Object.entries(ways)) {
    for (const [taken, given] of [['노을 정리', '노을 정리'], [long, long], ['Pine Ledger', 'pine LEDGER'], ['Élan', 'ÉLAN']]) {
      const paths = await vault()
      await createBot(paths, { name: taken! })
      await set(paths, given!).catch(() => undefined)
      const names = (await loadBots(paths)).map(bot => bot.name)
      expect(new Set(names.map(botNameKey)).size, way).toBe(names.length)
      expect(names.every(name => [...name].length <= BOT_NAME_CHARS), way).toBe(true)
    }
  }
  const paths = await vault()
  await createBot(paths, { name: '노을 정리' })
  const first = await createBot(paths, { name: '새 봇' }), second = await createBot(paths, { name: '새 봇' })
  expect([first.name, second.name]).toEqual(['새 봇', '새 봇'])
  expect(await renameBot(paths, first.id, ' 노을  정리 ')).toBe('노을 정리 2')
  expect(await renameBot(paths, second.id, '노을 정리')).toBe('노을 정리 3')
  expect(await renameBot(paths, second.id, '노을 정리 3')).toBe('노을 정리 3')
})

it('bots whose names differ only in letter case cannot coexist, so an @ name always reaches one bot', async () => {
  const paths = await vault()
  const room = await createBot(paths, { name: '본방' })
  const upper = await createBot(paths, { name: 'Moss' })
  const lower = await createBot(paths, { name: 'moss' })
  expect(lower.name).toBe('moss 2')
  await expect(updateBot(paths, upper.id, { name: 'MOSS 2' })).rejects.toThrow(/already has that name/)
  await updateBot(paths, upper.id, { name: 'MOSS' })
  const bots = await loadBots(paths)
  expect(mentions('@moss 봐줘', mentionRoster(bots, room.id))).toEqual([upper.id])
  expect(mentions('@Moss 2 봐줘', mentionRoster(bots, room.id))).toEqual([lower.id])
})
