import { safeStorage } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ConnectorError, renameWithRetry, type VaultPaths } from 'core'
import type { SecretStore } from './connectors.js'

function seal(value: string): string {
  if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new ConnectorError('no_secure_storage')
  return safeStorage.encryptString(value).toString('base64')
}

export function connectorSecrets(paths: VaultPaths, name = 'connector-sign-ins.json'): SecretStore {
  const file = join(paths.cache, name)
  let queue: Promise<unknown> = Promise.resolve()
  const read = async (): Promise<Record<string, string>> => {
    const kept = await readFile(file, 'utf8').then(text => JSON.parse(text) as unknown).catch(() => ({}))
    return typeof kept === 'object' && kept !== null && !Array.isArray(kept) ? kept as Record<string, string> : {}
  }
  const change = (work: (kept: Record<string, string>) => void): Promise<void> => {
    const next = queue.then(async () => {
      const kept = await read()
      work(kept)
      await mkdir(paths.cache, { recursive: true })
      const scratch = `${file}.${process.pid}.tmp`
      await writeFile(scratch, JSON.stringify(kept))
      await renameWithRetry(scratch, file)
    })
    queue = next.catch(() => undefined)
    return next
  }
  return {
    async get(key) {
      const sealed = (await read())[key]
      if (sealed === undefined) return undefined
      try { return safeStorage.decryptString(Buffer.from(sealed, 'base64')) } catch { return undefined }
    },
    set: (key, value) => change(kept => { kept[key] = seal(value) }),
    delete: key => change(kept => { delete kept[key] }),
    keys: async () => Object.keys(await read()),
  }
}
