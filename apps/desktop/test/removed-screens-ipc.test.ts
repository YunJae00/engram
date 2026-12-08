import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const src = resolve(__dirname, '../src')
const read = (dir: string): string => readdirSync(join(src, dir), { withFileTypes: true }).filter(one => one.isFile() && /\.tsx?$/.test(one.name)).map(one => readFileSync(join(src, dir, one.name), 'utf8')).join('\n')
const REMOVED = {
  'external connections': ['mcp:info', 'mcp:clients', 'mcp:connectDesktop', 'mcp:connectCode', 'mcp:connectCodex', 'mcp:status', 'mcp:enable', 'mcp:stop'],
  developers: ['devState', 'devCreate', 'devSend', 'devStop', 'devRespond', 'devGit', 'devCommit'],
  notes: ['notes:read', 'notes:readBody', 'notes:saveBody', 'notes:updateMeta', 'notes:verify', 'notes:unlink', 'lineage:chain'],
  review: ['cards:detail', 'cards:approve', 'cards:reject', 'inbox:retry'],
  diagnostics: ['diagnostics:info', 'logs:export', 'sync:status', 'sync:now', 'sync:brief', 'import:pick', 'sessionwatch:get', 'sessionwatch:set', 'activity:set'],
  'new bot dialog': ['bots:createFromTemplate', 'models:list'],
}

it.each(Object.entries(REMOVED))('the %s screen left no channel in main or preload', (_screen, channels) => {
  const code = `${read('main')}\n${read('preload')}`
  expect(channels.filter(channel => code.includes(`'${channel}'`))).toEqual([])
})

it('no external client can be connected or started: the bridge file and its server are gone', () => {
  const code = read('main')
  expect(code).not.toContain('external-connection.json')
  expect(code).not.toContain('engram_begin')
})

it('account usage stays reachable from the window', () => {
  expect(read('preload')).toContain("ipcRenderer.invoke('devUsage'")
  expect(read('main')).toContain("ipcMain.handle('devUsage'")
})
