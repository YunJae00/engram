import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const src = resolve(__dirname, '../src')
const read = (dir: string): string => readdirSync(join(src, dir), { withFileTypes: true }).filter(one => one.isFile() && /\.tsx?$/.test(one.name)).map(one => readFileSync(join(src, dir, one.name), 'utf8')).join('\n')
const main = read('main'), preload = read('preload')
const REMOVED: [string, string][] = [
  ['devOpenLink', 'devOpenLink'],
  ['devState', 'devState'],
  ['devPreferences', 'devPreferences'],
  ['devAddRepo', 'devAddRepo'],
  ['devRemoveRepo', 'devRemoveRepo'],
  ['devCreate', 'devCreate'],
  ['devSession', 'devSession'],
  ['devSend', 'devSend'],
  ['devFollowup', 'devFollowup'],
  ['devQueued', 'devQueued'],
  ['devStop', 'devStop'],
  ['devRespond', 'devRespond'],
  ['devExternal', 'devExternal'],
  ['devExternalRead', 'devExternalRead'],
  ['devFork', 'devFork'],
  ['devGit', 'devGit'],
  ['devStage', 'devStage'],
  ['devCommit', 'devCommit'],
  ['devFileReview', 'devFileReview'],
  ['devUndoHunk', 'devUndoHunk'],
  ['devRules', 'devRules'],
  ['devRemoveRule', 'devRemoveRule'],
  ['devCommands', 'devCommands'],
  ['devProjectCommands', 'devProjectCommands'],
  ['devConfigure', 'devConfigure'],
  ['activitySet', 'activity:set'],
  ['sessionWatchGet', 'sessionwatch:get'],
  ['sessionWatchSet', 'sessionwatch:set'],
  ['syncStatus', 'sync:status'],
  ['syncNow', 'sync:now'],
  ['syncBrief', 'sync:brief'],
  ['importPick', 'import:pick'],
  ['mcpInfo', 'mcp:info'],
  ['mcpClients', 'mcp:clients'],
  ['mcpConnectDesktop', 'mcp:connectDesktop'],
  ['mcpConnectCode', 'mcp:connectCode'],
  ['mcpConnectCodex', 'mcp:connectCodex'],
  ['mcpStatus', 'mcp:status'],
  ['mcpEnable', 'mcp:enable'],
  ['mcpStop', 'mcp:stop'],
  ['diagnostics', 'diagnostics:info'],
  ['exportLogs', 'logs:export'],
  ['readNote', 'notes:read'],
  ['saveNoteBody', 'notes:saveBody'],
  ['updateMeta', 'notes:updateMeta'],
  ['verifyNote', 'notes:verify'],
  ['unlinkNote', 'notes:unlink'],
  ['lineageChain', 'lineage:chain'],
  ['readNoteBody', 'notes:readBody'],
  ['cardDetail', 'cards:detail'],
  ['approveCard', 'cards:approve'],
  ['rejectCard', 'cards:reject'],
  ['inboxRetry', 'inbox:retry'],
  ['botCreateFromTemplate', 'bots:createFromTemplate'],
  ['modelsList', 'models:list'],
]

it.each(REMOVED)('a removed screen left no %s call: preload does not expose it and main does not handle %s', (member, channel) => {
  expect(preload).not.toMatch(new RegExp(`^\\s+${member}:`, 'm'))
  expect(`${main}\n${preload}`).not.toContain(`'${channel}'`)
})

it('no external client can be connected or started: the bridge file and its server are gone', () => {
  expect(main).not.toContain('external-connection.json')
  expect(main).not.toContain('engram_begin')
})

it('account usage stays reachable from the window', () => {
  expect(preload).toContain("ipcRenderer.invoke('devUsage'")
  expect(main).toContain("ipcMain.handle('devUsage'")
})
