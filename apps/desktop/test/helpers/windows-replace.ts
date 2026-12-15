import { resolve } from 'node:path'

type Files = typeof import('node:fs/promises')

export const refused: string[] = []
const reading = new Map<string, number>()
const turn = () => new Promise(next => setImmediate(next))

export function windowsReplace(real: Files): Files {
  const readFile = (async (file: Parameters<Files['readFile']>[0], ...rest: unknown[]) => {
    const key = typeof file === 'string' ? resolve(file) : ''
    reading.set(key, (reading.get(key) ?? 0) + 1)
    try {
      const bytes = await (real.readFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest)
      await turn()
      return bytes
    } finally { reading.set(key, reading.get(key)! - 1) }
  }) as Files['readFile']
  const rename = (async (from: string, to: string) => {
    if (reading.get(resolve(to))) { refused.push(to); throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' }) }
    return real.rename(from, to)
  }) as Files['rename']
  return { ...real, readFile, rename, default: { ...real, readFile, rename } } as Files
}

export const noRetry = (actual: typeof import('../../../../packages/core/src/rename-with-retry.js')) => ({
  retryTransient: <T>(run: () => Promise<T>) => actual.retryTransient(run, false),
  renameWithRetry: (source: string, target: string) => actual.renameWithRetry(source, target, false),
})

type SyncFiles = typeof import('node:fs')

export function noMacBrowsers(real: SyncFiles): SyncFiles {
  const existsSync = ((file: Parameters<SyncFiles['existsSync']>[0]) => !String(file).startsWith('/Applications/') && real.existsSync(file)) as SyncFiles['existsSync']
  return { ...real, existsSync, default: { ...real, existsSync } } as SyncFiles
}
