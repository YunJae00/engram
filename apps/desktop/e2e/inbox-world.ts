import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { addBotTask, createBot, initVault, localDay, readBotTranscript, resetBotsToV2, type VaultPaths } from 'core'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))

export async function inboxWorld(prefix: string): Promise<{ paths: VaultPaths; botId: string; launch(gap?: string): Promise<ElectronApplication> }> {
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(join(tmp, `${prefix}-`)), userData = await mkdtemp(join(tmp, `${prefix}-data-`)), mock = await mkdtemp(join(tmp, `${prefix}-mock-`))
  const paths = await initVault(root, { git: false })
  await resetBotsToV2(paths)
  const botId = (await createBot(paths, { name: '서연' })).id
  await writeFile(join(mock, 'default.md'), '{{task}} 답이에요.')
  await writeFile(join(userData, 'settings.json'), JSON.stringify({ uiLanguage: 'ko' }))
  const launch = (gap = '1200'): Promise<ElectronApplication> => electron.launch({ args: [fileURLToPath(new URL('../out/main/index.js', import.meta.url)), '--no-sandbox'], env: { ...process.env, ENGRAM_VAULT: root, ENGRAM_TEST_SPEECH: 'unavailable', ENGRAM_USERDATA: userData, ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1', ENGRAM_ENGINE: 'mock', ENGRAM_MOCK_DIR: mock, ENGRAM_TEST_MOCK_GAP_MS: gap, ENGRAM_TEST_FAST_SCHEDULE: '1', ENGRAM_HIDDEN: '1' } })
  return { paths, botId, launch }
}

export const dueNow = (paths: VaultPaths, botId: string, name: string, goal: string) => {
  const now = new Date()
  return addBotTask(paths, botId, { name, goal, schedule: { days: [], hour: now.getHours(), minute: now.getMinutes(), on: localDay(now) } }, new Date(now.getTime() - 120_000))
}

export const said = async (paths: VaultPaths, botId: string): Promise<string[]> => (await readBotTranscript(paths, botId)).filter(turn => !turn.progress).map(turn => `${turn.role}${turn.scheduled ? '*' : ''} ${turn.text}`)
