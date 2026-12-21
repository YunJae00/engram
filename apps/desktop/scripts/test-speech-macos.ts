import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from '@playwright/test'
import { initVault, loadBots, readBotTranscript, resetBotsToV2 } from 'core'
import { listWindow } from '../e2e/room-window.mjs'

if (process.platform !== 'darwin') throw new Error('The speech check runs on a Mac with a microphone and speakers; build first with pnpm --filter desktop build')
const desktop = fileURLToPath(new URL('..', import.meta.url))
const out = join(desktop, '../../tmp/speech-macos')
const vault = join(out, 'vault'), profile = join(out, 'profile')
rmSync(out, { recursive: true, force: true })
mkdirSync(profile, { recursive: true })
const paths = await initVault(vault, { git: false })
await resetBotsToV2(paths)
const lead = (await loadBots(paths)).find(bot => bot.primary)
if (!lead) throw new Error('a primary bot is seeded')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({ uiLanguage: 'ko', theme: 'light' }))
const app = await _electron.launch({ executablePath: createRequire(join(desktop, 'package.json'))('electron') as string, args: [join(desktop, 'out/main/index.js'), '--no-sandbox'], timeout: 120_000,
  env: { ...process.env as Record<string, string>, ENGRAM_VAULT: vault, ENGRAM_USERDATA: profile, ENGRAM_ENGINE: 'mock', ENGRAM_HIDDEN: '1', ENGRAM_NO_GIT: '1', ENGRAM_NO_AUTOTIDY: '1' } })
try {
  const list = await listWindow(app)
  await list.evaluate(room => (window as unknown as { engram: { speechListen(room: string, korean: boolean): Promise<void> } }).engram.speechListen(room, true), lead.id)
  execFileSync('say', ['-v', 'Yuna', '멈춰'])
  const deadline = Date.now() + 20_000
  let heard: string | undefined
  while (!heard && Date.now() < deadline) {
    heard = (await readBotTranscript(paths, lead.id)).find(turn => turn.role === 'user')?.text
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  await list.evaluate(() => (window as unknown as { engram: { speechListen(room: null, korean: boolean): Promise<void> } }).engram.speechListen(null, true))
  console.log(JSON.stringify({ heard: heard ?? null }))
  if (heard !== '멈춰.') process.exitCode = 1
} finally {
  await app.close()
}
