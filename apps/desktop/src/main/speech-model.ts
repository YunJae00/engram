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

async function kept(partial: string, file: ModelFile): Promise<{ size: number; hash: ReturnType<typeof createHash> }> {
  const hash = createHash('sha256')
  try {
    const size = (await stat(partial)).size
    if (size >= file.size) throw new Error('Speech model download is larger than expected')
    for await (const chunk of createReadStream(partial, { highWaterMark: 1 << 20 })) hash.update(chunk as Buffer)
    return { size, hash }
  } catch {
    await rm(partial, { force: true })
    return { size: 0, hash: createHash('sha256') }
  }
}

async function fetchFile(dir: string, file: ModelFile, got: (bytes: number) => void): Promise<void> {
  const target = join(dir, file.name)
  if (await intact(target, file)) { got(file.size); return }
  await rm(target, { force: true })
  const partial = `${target}.part`
  let { size, hash } = await kept(partial, file)
  const response = await net.fetch(file.url, { credentials: 'omit', ...(size ? { headers: { range: `bytes=${size}-` } } : {}) })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    if (response.status === 416) await rm(partial, { force: true })
    throw new Error(`Speech model download failed (${response.status})`)
  }
  if (response.status !== 206) { size = 0; hash = createHash('sha256') }
  const reader = response.body.getReader()
  let handle: Awaited<ReturnType<typeof open>> | undefined
  let damaged = false
  try {
    handle = await open(partial, size ? 'a' : 'w')
    got(size)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > file.size) { damaged = true; throw new Error('Speech model download is larger than expected') }
      hash.update(value)
      await handle.writeFile(value)
      got(size)
    }
    if (size !== file.size) throw new Error('Speech model download was cut off')
    if (hash.digest('hex') !== file.sha256) { damaged = true; throw new Error('Speech model download is damaged') }
    await handle.close(); handle = undefined
    await renameWithRetry(partial, target)
  } finally {
    await reader.cancel().catch(() => undefined)
    await handle?.close()
    if (damaged) await unlink(partial).catch(() => undefined)
  }
}

export async function fetchModel(dir: string, files: readonly ModelFile[], progress: (fraction: number) => void = () => undefined): Promise<void> {
  await mkdir(dir, { recursive: true })
  const total = files.reduce((sum, file) => sum + file.size, 0)
  let before = 0
  for (const file of files) {
    await fetchFile(dir, file, bytes => progress((before + bytes) / total))
    before += file.size
  }
}

let pending: Promise<void> | undefined
const watching = new Set<(fraction: number) => void>()
export function speechModel(signal: AbortSignal, progress: (fraction: number) => void = () => undefined): Promise<void> {
  pending ??= fetchModel(speechModelDir(), pins.files, fraction => { for (const tell of watching) tell(fraction) }).finally(() => { pending = undefined })
  const download = pending
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const stop = () => { watching.delete(progress); reject(signal.reason) }
    watching.add(progress)
    signal.addEventListener('abort', stop, { once: true })
    download.then(resolve, reject).finally(() => { watching.delete(progress); signal.removeEventListener('abort', stop) })
  })
}
