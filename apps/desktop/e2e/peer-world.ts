import { _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { createBot, initVault, listTasks, readBotTranscript, resetBotsToV2, type Bot, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roomWindow } from './room-window.mjs'

const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
export interface Step { say?: string; tool?: string; args?: Record<string, unknown>; wait?: number; detach?: true }
export type Turns = Record<string, Step[][]>
export const handBack = (text: string, source = 'https://found.example/it'): Step => ({ tool: 'hand_back', args: { items: [{ text, sources: [source] }], status: 'done' } })
export const assign = (...parts: { who: string; brief: string; reply?: false; make?: true }[]): Step => ({ tool: 'assign', args: { ask: parts.map(part => part.brief).join(', '), parts } })
export const ask = (who: string, question: string): Step => ({ tool: 'ask_teammate', args: { who, question } })

export async function peerWorld(prefix: string, names: readonly string[], turns: Turns): Promise<{ paths: VaultPaths; userData: string; bots: Record<string, Bot>; launch(next?: Turns, env?: Record<string, string>): Promise<ElectronApplication> }> {
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, `${prefix}-`)), userData = await mkdtemp(join(tmp, `${prefix}-data-`)), mock = await mkdtemp(join(tmp, `${prefix}-mock-`))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const bots: Record<string, Bot> = {}
  for (const name of names) bots[name] = await createBot(paths, { name })
  await writeFile(join(mock, 'script.json'), JSON.stringify({ turns }))
  await writeFile(join(mock, 'default.md'), '네.')
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko' }))
  const launch = async (next?: Turns, env: Record<string, string> = {}): Promise<ElectronApplication> => { if (next) await writeFile(join(mock, 'script.json'), JSON.stringify({ turns: next })); return launched(env) }
  const launched = (env: Record<string, string>): Promise<ElectronApplication> => electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_FAST_SCHEDULE: '1', ENGRAM_HIDDEN: '1', ...env } })
  return { paths, userData, bots, launch }
}

export const room = async (paths: VaultPaths, bot: Bot): Promise<string[]> => (await readBotTranscript(paths, bot.id)).filter(turn => !turn.progress).map(turn => turn.sent ? `→${turn.sent.to?.name ?? ''}` : `${turn.role === 'user' ? turn.by ? `${turn.by.name}>` : '나>' : ''}${turn.text}`)
export const jobs = async (paths: VaultPaths, bot: Bot) => (await listTasks(paths)).filter(task => task.botId === bot.id)
export async function say(app: ElectronApplication, bot: Bot, text: string): Promise<Page> {
  const page = await roomWindow(app, bot.id)
  const input = page.getByTestId('bots-input')
  await input.fill(text)
  await input.press('Enter')
  return page
}
export const NO_ERROR = '[data-testid=chat-notice], [data-testid=bubble-resend], .bubble-msg.error'

function rowsOf(root: Element): string[] {
  return [...root.querySelectorAll<HTMLElement>('.bubble-msg, [data-testid=sent-marker], [data-testid=request-line], [data-testid=room-event]')].filter(node => node.getClientRects().length).map(node => {
    const text = node.innerText.replace(/\s+/g, ' ').trim()
    if (node.matches('[data-testid=sent-marker]')) return `항목:${node.querySelector<HTMLElement>('.sent-name')?.innerText.trim() ?? ''}·${node.querySelector<HTMLElement>('[data-testid=sent-status]')?.innerText.trim() ?? ''}`
    if (node.matches('[data-testid=request-line]')) return `기록:${node.querySelector<HTMLElement>('.request-from')?.innerText.trim() ?? text}`
    if (node.matches('[data-testid=room-event]')) return `알림:${text}`
    return `${node.classList.contains('user') ? '나' : '봇'}:${text}`
  })
}

export const visibleRows = (root: Page | Locator): Promise<string[]> => ('goto' in root ? root.locator('body') : root).evaluate(rowsOf)

const sameRow = (before: string, after: string): boolean => before === after || before.startsWith('항목:') && after.startsWith(before.slice(0, before.indexOf('·') + 1)) || before.startsWith('봇:') && after.startsWith(before)

export function flicker(samples: readonly string[][]): string[] {
  return samples.flatMap((after, at) => {
    const before = samples[at - 1]
    return before && before.some((row, i) => !after[i] || !sameRow(row, after[i]!)) ? [`${JSON.stringify(before)} -> ${JSON.stringify(after)}`] : []
  })
}

export function watchRows(root: Page | Locator, everyMs = 100): () => Promise<string[][]> {
  const log: string[][] = []
  let on = true
  const sampled = (async () => {
    while (on) {
      const now = await visibleRows(root).catch(() => undefined)
      if (now && JSON.stringify(now) !== JSON.stringify(log.at(-1))) log.push(now)
      await new Promise(resolve => setTimeout(resolve, everyMs))
    }
  })()
  return async () => { on = false; await sampled; return log }
}
