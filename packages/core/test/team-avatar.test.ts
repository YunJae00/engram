import { expect, it } from 'vitest'
import { resolveCharacter } from '../src/bot-character.js'
import { TINTS } from '../src/bot-fields.js'
import { createBot, loadBots } from '../src/bots.js'
import { teamTool, type Picture } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const SMALL = 'data:image/jpeg;base64,/9j/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U'

async function team(picture?: Picture) {
  const paths = await initVault(await tmpVaultRoot('team-avatar'), { git: false })
  const own = await createBot(paths, { name: '하늘' })
  const mate = await createBot(paths, { name: '바다' })
  const asked: string[] = []
  const changes: string[][] = []
  const tool = teamTool(paths, created => changes.push(created), picture && (async image => { asked.push(image); return picture(image) }))
  const run = async (avatar: string[]) => JSON.parse(await tool.run({ avatar }, { task: '' })) as Record<string, unknown>
  const faces = async () => Object.fromEntries((await loadBots(paths)).map(bot => [bot.name, bot.avatar]))
  return { own, mate, asked, changes, run, faces }
}

it('sets any of the person\'s bots to the attached picture the processor made, a preset tint, or back to its drawn default, and says which in fields', async () => {
  const { own, mate, asked, changes, run, faces } = await team(async () => ({ image: SMALL }))
  expect(await run(['바다', '바닷가.jpg'])).toMatchObject({ changed: true, avatar: { who: '바다', now: 'picture' } })
  expect(asked).toEqual(['바닷가.jpg'])
  expect((await faces())['바다']).toEqual({ image: SMALL })
  expect(await run(['하늘', 'teal'])).toMatchObject({ changed: true, avatar: { who: '하늘', now: 'teal' } })
  expect((await faces())['하늘']).toEqual({ tint: TINTS.indexOf('teal') })
  expect(await run(['바다', 'none'])).toMatchObject({ changed: true, avatar: { who: '바다', now: 'default' } })
  expect((await faces())['바다']).toEqual({ character: resolveCharacter(mate.id, undefined) })
  expect(own.id).not.toBe(mate.id)
  expect(changes).toEqual([[], [], []])
})

it('refuses with the processor\'s reason, an unknown bot, a missing picture port, or an empty or unknown name, and changes nothing', async () => {
  const { run, faces, changes } = await team(async () => ({ refused: 'Only a PNG or JPEG picture can be used.' }))
  const before = await faces()
  expect(await run(['바다', 'logo.svg'])).toMatchObject({ changed: false, refused: [{ who: '바다', reason: 'Only a PNG or JPEG picture can be used.' }] })
  expect(await run(['구름', 'rose'])).toMatchObject({ changed: false, refused: [{ who: '구름', reason: 'No teammate by that name.' }] })
  expect(await run(['바다'])).toMatchObject({ changed: false })
  expect(await run(['바다', 'gold'])).toMatchObject({ changed: false })
  expect(await faces()).toEqual(before)
  expect(changes).toEqual([])
  const bare = await team()
  expect(await bare.run(['바다', '사진.png'])).toMatchObject({ changed: false, refused: [{ who: '바다', reason: 'No picture is attached in this chat.' }] })
})

it('reads every result as facts with no Hangul of its own', async () => {
  const { run } = await team(async () => ({ refused: 'The picture is over 5 MB.' }))
  for (const avatar of [['Dawn', 'a.png'], ['바다', 'a.png'], ['바다', 'amber']]) {
    const said = JSON.stringify(await run(avatar)).replaceAll('바다', '').replaceAll('하늘', '')
    expect(said).not.toMatch(/\p{Script=Hangul}/u)
  }
})
