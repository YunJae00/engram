import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { changeRooms, jobParts, listTasks, newRoom, readBotTranscript, type Bot, type VaultPaths } from 'core'
import { assign, handBack, NO_ERROR, peerWorld } from './peer-world.js'
import { roomWindow } from './room-window.mjs'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const seedGroup = async (paths: VaultPaths, members: readonly Bot[]): Promise<string> => {
  const made = await changeRooms(paths, (rooms, bots) => { const one = newRoom(members.map(bot => bot.id), bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  return made.value.id
}
const handedTo = async (paths: VaultPaths, id: string): Promise<string[]> => (await readBotTranscript(paths, id)).flatMap(turn => turn.sent ? [turn.sent.to?.name ?? ''] : [])
const jobsIn = async (paths: VaultPaths, id: string): Promise<string[][]> => (await listTasks(paths)).filter(task => task.room === id && jobParts(task).length).map(task => [task.botId, ...jobParts(task).map(m => m.role)])
async function send(page: Page, text: string): Promise<void> {
  const input = page.getByTestId('bots-input')
  await input.fill(text)
  await input.press('Enter')
}

test('three members are asked for work that needs teammates: the first hands it out once, the others start nothing, a follow-up that names nobody goes to the owner and adds a part to the same job, and one result arrives', async () => {
  const again = assign({ who: '미르', brief: '양평 워크숍 장소 찾기' })
  const world = await peerWorld('e2e-group-one-job', ['가람', '나린', '다솜', '라온', '미르'], {
    가람: [[{ say: '라온한테 맡길게요.' }, assign({ who: '라온', brief: '가평 워크숍 장소 찾기' })], [{ say: '강촌도 넣을게요.' }, assign({ who: '미르', brief: '강촌 워크숍 장소 찾기' })], [{ say: '가평은 라온이, 강촌은 미르가 찾아왔어요.' }]],
    나린: [[again, { say: '가람이 맡아서 하고 있어요.' }]],
    다솜: [[again, { say: '저는 더할 게 없어요.' }]],
    라온: [[{ say: '가평 볼게요.' }, { wait: 12_000 }, handBack('가평에는 강가 연수원이 있어요.')]],
    미르: [[{ say: '강촌 볼게요.' }, handBack('강촌에는 숲속 세미나실이 있어요.')]],
  })
  const { 가람: owner, 나린: second, 다솜: third } = world.bots
  const id = await seedGroup(world.paths, [owner!, second!, third!])
  app = await world.launch()
  const page = await roomWindow(app, id)
  await send(page, '@가람 @나린 @다솜 봄 워크숍 장소 나눠서 알아봐 줘')
  await expect(page.getByText('저는 더할 게 없어요.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('가람이 맡아서 하고 있어요.')).toBeVisible()
  await expect(page.getByTestId('activity-names')).toHaveText('라온')
  await expect.poll(() => jobsIn(world.paths, id)).toEqual([[owner!.id, '라온']])

  await send(page, '아 강촌도 후보에 넣어줘')
  await expect.poll(() => jobsIn(world.paths, id), { timeout: 30_000 }).toEqual([[owner!.id, '라온', '미르']])
  await expect(page.getByTestId('job-card')).toHaveCount(0)

  await expect(page.getByText('가평은 라온이, 강촌은 미르가 찾아왔어요.')).toBeVisible({ timeout: 40_000 })
  await expect.poll(() => handedTo(world.paths, id)).toEqual(['라온', '미르'])
  await expect.poll(() => jobsIn(world.paths, id)).toEqual([[owner!.id, '라온', '미르']])
  await expect.poll(async () => (await readBotTranscript(world.paths, id)).filter(turn => turn.role === 'assistant' && turn.by && !turn.progress).map(turn => turn.by!.name)).toEqual(['나린', '다솜', '가람'])
  await expect(page.locator(NO_ERROR)).toHaveCount(0)
})
