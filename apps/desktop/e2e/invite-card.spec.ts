import { expect, test, type ElectronApplication } from '@playwright/test'
import { peerWorld, say } from './peer-world.js'

let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close(); app = undefined })

const theirs = 'openus://friend/WzIsInIiLCLtlZjrnowiLCLrj4TthqDrpqwiLCJxVzN4T2pfS2w4ZFJ2Mm1MbllwNHRBNmhaMFNjMUJ1R2tWZkVpWGFNd05vIiwiN1RyLTlkWWtfUTIiLDE3OTg3NjU0MzJdCnd.Xk3_aQ'
const mine = 'openus://friend/WzIsImkiLCLsnKTsnqwiLCLrr7jrpbQiLCJBYkNkRWZHaElqS2xNbk9wUXJTdFV2V3hZejAxMjM0NTY3ODlfLSIsInBRcjhzVHVWd1gwIiwxNzk4NzY1NDMyXQp.Zz9-Lm'

test('a friend link in either bubble reads as one invite card with a copy button, beside the words around it and never as its raw text', async () => {
  const world = await peerWorld('e2e-invite-card', ['미르'], { 미르: [[{ say: `받았어요. 이 답장 링크를 보내 주세요.\n\n${mine}` }]] })
  app = await world.launch()
  const page = await say(app, world.bots['미르']!, `이 링크로 친구 해줘 ${theirs}`)
  const asked = page.locator('.bubble-msg.user').last()
  await expect(asked.locator('.chat-user-text')).toHaveText('이 링크로 친구 해줘')
  await expect(asked.getByTestId('invite-card')).toHaveCount(1)
  const answer = page.locator('.bubble-msg.assistant').last()
  await expect(answer).toContainText('받았어요. 이 답장 링크를 보내 주세요.', { timeout: 20_000 })
  const card = answer.getByTestId('invite-card')
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('친구 링크')
  await expect(card).toContainText('복사해서 친구에게 보내 주세요.')
  const thread = await page.locator('.bots-thread').innerText()
  expect(thread).not.toContain('openus://')
  expect(thread).not.toContain(mine.slice(20, 40))
  await card.getByTestId('invite-copy').click()
  await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(mine)
  await expect(card.getByTestId('invite-copy')).toHaveText('복사했어요')
  await asked.getByTestId('invite-copy').click()
  await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toBe(theirs)
})
