import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { loadBots } from '../src/bots.js'
import { sendPeer, type AssignHost } from '../src/company-tools.js'
import type { DelegatedTask } from '../src/delegated-tasks.js'
import type { VaultPaths } from '../src/vault.js'

const TMP_ROOT = fileURLToPath(new URL('../../../tmp/', import.meta.url))

export async function tmpVaultRoot(prefix: string): Promise<string> {
  await mkdir(TMP_ROOT, { recursive: true })
  return mkdtemp(join(TMP_ROOT, `${prefix}-`))
}


export const copyRefused = (): NodeJS.ErrnoException => Object.assign(new Error('EACCES: permission denied, copyfile'), { code: 'EACCES' })

export async function absentAfter(ran: () => unknown, absent: () => unknown): Promise<void> {
  expect(await ran(), 'the code under test never ran, so what it left undone proves nothing').toBeTruthy()
  await absent()
}

export const asNote = (reply: string): string => JSON.stringify({ type: 'note', decay: 'slow', body: '', happened_at: null, valid_until: null, salience: 'normal', triggers: null, open_loop: false, due_at: null, ...JSON.parse(reply) })

export const asBrief = (fields: Record<string, unknown> = {}): string => JSON.stringify({ written: true, start: '', todo: [], upcoming: [], review: [], ...fields })

export const asDigest = (fields: Record<string, unknown> = {}): string => JSON.stringify({ written: true, accumulated: [], cooling: [], orphans: [], ...fields })

export const peerEnds = (paths: VaultPaths, task: DelegatedTask): Pick<AssignHost, 'self' | 'peer'> => ({
  self: task.botId,
  peer: async (to, part, options = {}) => sendPeer(paths, { task, part, from: options.from ?? { id: task.botId, name: (await loadBots(paths)).find(bot => bot.id === task.botId)?.name.trim() ?? task.botId }, to, ...(options.note ? { note: true as const } : {}) }),
})
