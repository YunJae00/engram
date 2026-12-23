import { app, net } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from 'core'
import pins from './speech-model.json'

export interface ModelFile { name: string; url: string; size: number; sha256: string }

export const speechModelDir = (): string => join(app.getPath('userData'), 'speech-model')

async function intact(path: string, file: ModelFile): Promise<boolean> {
  try {
    if ((await stat(path)).size !== file.size) return false
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) hash.update(chunk as Buffer)
    return hash.digest('hex') === file.sha256
  } catch { return false }
}

async function fetchFile(dir: string, file: ModelFile): Promise<void> {
  const target = join(dir, file.name)
  if (await intact(target, file)) return
  await rm(target, { force: true })
  const response = await net.fetch(file.url, { credentials: 'omit' })
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`Speech model download failed (${response.status})`) }
  const partial = `${target}.part`
  const reader = response.body.getReader(), hash = createHash('sha256')
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(partial, 'w')
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > file.size) throw new Error('Speech model download is larger than expected')
      hash.update(value)
      await handle.writeFile(value)
    }
    if (size !== file.size || hash.digest('hex') !== file.sha256) throw new Error('Speech model download is damaged')
    await handle.close(); handle = undefined
    await renameWithRetry(partial, target)
  } finally {
    await reader.cancel().catch(() => undefined)
    await handle?.close()
    await unlink(partial).catch(() => undefined)
  }
}

export async function fetchModel(dir: string, files: readonly ModelFile[]): Promise<void> {
  await mkdir(dir, { recursive: true })
  for (const file of files) await fetchFile(dir, file)
}

let pending: Promise<void> | undefined
export function speechModel(signal: AbortSignal): Promise<void> {
  pending ??= fetchModel(speechModelDir(), pins.files).finally(() => { pending = undefined })
  const download = pending
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
    download.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
