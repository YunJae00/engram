import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { peerWorld, say, visibleRows } from './peer-world.js'

const NAME = '유약 배합표.md', ASKED = `카드:${NAME} 파일을 지울까요?`, SAID = '공방 폴더 유약 배합표 치워 줘'
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined) })

async function asked(prefix: string, answer: string) {
  const world = await peerWorld(prefix, ['도예'], { 도예: [[{ tool: 'delete_file', args: { name: NAME } }, { say: answer }]] })
  const file = join(world.paths.workspace, '공방', NAME)
  await mkdir(join(world.paths.workspace, '공방'), { recursive: true })
  await writeFile(file, '장석 40, 규석 30')
  app = await world.launch()
  const page = await say(app, world.bots['도예']!, SAID)
  const thread = page.getByTestId('bots-thread')
  await expect.poll(() => visibleRows(thread), { timeout: 30_000 }).toEqual([`나:${SAID}`, ASKED])
  await expect(page.getByTestId('task-approvals').locator('button')).toHaveCount(2)
  return { page, thread, there: () => stat(file).then(() => true, () => false) }
}

test('a delete asks once on a card that names the file, and allowing it removes the file', async () => {
  const { page, thread, there } = await asked('e2e-delete-file-allow', '지웠어요.')
  expect(await there()).toBe(true)
  await page.getByTestId('task-approvals').locator('button.primary').click()
  await expect.poll(there, { timeout: 30_000 }).toBe(false)
  await expect.poll(() => visibleRows(thread), { timeout: 30_000 }).toEqual([`나:${SAID}`, `결정:${NAME} 파일을 지울까요? · 허용함`, '봇:지웠어요.'])
})

test('declining the card leaves the file where it was', async () => {
  const { page, thread, there } = await asked('e2e-delete-file-decline', '그대로 뒀어요.')
  await page.getByTestId('task-approvals').locator('button.secondary').click()
  await expect.poll(() => visibleRows(thread), { timeout: 30_000 }).toEqual([`나:${SAID}`, `결정:${NAME} 파일을 지울까요? · 거절함`, '봇:그대로 뒀어요.'])
  expect(await there()).toBe(true)
})
