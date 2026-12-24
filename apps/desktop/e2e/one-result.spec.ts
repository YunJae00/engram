import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readBotTranscript, type Bot } from 'core'
import { assign, handBack, NO_ERROR, peerWorld } from './peer-world.js'
import { listWindow } from './room-window.mjs'

const FIRST = '보람은 우산 대여소를 찾았고, 다온은 아직 보는 중이에요.', SECOND = '보람은 우산 대여소를, 다온은 우비 파는 곳을 찾아왔어요.'
let app: ElectronApplication | undefined
test.afterEach(async () => { await app?.close().catch(() => undefined); app = undefined })

async function started(prefix: string): Promise<{ list: Page; lead: Bot; other: Bot; open(id: string): Promise<void>; results(): Promise<string[]> }> {
  const world = await peerWorld(prefix, ['가온', '보람', '다온'], {
    가온: [[{ say: '둘한테 나눠 맡길게요.' }, assign({ who: '보람', brief: '역 근처 우산 대여소 찾기' }, { who: '다온', brief: '역 근처 우비 파는 곳 찾기' })], [{ say: FIRST }], [{ say: SECOND }]],
    보람: [[handBack('역 2번 출구에 우산 대여소가 있어요.')]],
    다온: [[{ wait: 38_000 }, handBack('역 지하상가에서 우비를 팔아요.')]],
  })
  const lead = world.bots['가온']!, other = world.bots['보람']!
  app = await world.launch()
  const list = await listWindow(app)
  const pane = list.locator('[data-testid=main-room]')
  const open = async (id: string) => { await list.getByTestId(`list-row-${id}`).click(); await pane.locator(`[data-room="${id}"]`).waitFor({ state: 'attached' }) }
  await open(lead.id)
  await pane.getByTestId('bots-input').fill('장마철 준비물 파는 데 둘이 나눠서 봐 줘')
  await pane.getByTestId('bots-input').press('Enter')
  await expect(pane.getByText(FIRST)).toBeVisible({ timeout: 60_000 })
  return { list, lead, other, open, results: async () => (await readBotTranscript(world.paths, lead.id)).filter(turn => turn.role === 'assistant' && [FIRST, SECOND].includes(turn.text)).map(turn => turn.text) }
}

test('a job\'s result written a second time replaces the text inside the same row: the node that showed the first result shows the second, and no second result row is drawn or stored', async () => {
  test.setTimeout(150_000)
  const { list, results } = await started('e2e-one-result-row')
  const pane = list.locator('[data-testid=main-room]'), turns = pane.locator('.bubble-turn.theirs')
  const count = await turns.count()
  await turns.filter({ hasText: FIRST }).evaluate(node => { node.setAttribute('data-kept', 'first') })
  await expect(pane.getByText(SECOND)).toBeVisible({ timeout: 60_000 })
  await expect(turns.filter({ hasText: SECOND })).toHaveAttribute('data-kept', 'first')
  await expect(pane.getByText(FIRST)).toHaveCount(0)
  await expect(turns).toHaveCount(count)
  await expect.poll(results).toEqual([SECOND])
  await expect(pane.getByTestId('sent-marker')).toHaveCount(2)
  await expect(list.locator(NO_ERROR)).toHaveCount(0)
})

test('a result replaced while the person looks at another room counts as unread again and raises one notification', async () => {
  test.setTimeout(150_000)
  const { list, lead, other, open, results } = await started('e2e-one-result-unread')
  await app!.evaluate(({ Notification }) => {
    const box = globalThis as unknown as { notes: { title: string; body: string }[] }
    box.notes = []
    process.env['ENGRAM_HIDDEN'] = '0'
    Notification.prototype.show = function show(this: Electron.Notification) { box.notes.push({ title: this.title, body: this.body }) }
  })
  const notes = () => app!.evaluate(() => (globalThis as unknown as { notes: { title: string; body: string }[] }).notes)
  const unread = list.getByTestId(`list-row-${lead.id}`).getByTestId('list-unread')
  await open(other.id)
  await expect(unread).toHaveCount(0)
  await expect(unread).toHaveText('1', { timeout: 60_000 })
  await expect.poll(results).toEqual([SECOND])
  await expect.poll(notes, { timeout: 10_000 }).toEqual([{ title: '가온', body: SECOND }])
  await open(lead.id)
  await expect(list.locator('[data-testid=main-room]').getByText(SECOND)).toBeVisible()
  await expect(unread).toHaveCount(0)
  expect(await notes()).toHaveLength(1)
})
