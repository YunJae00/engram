import { writeJsonFile } from 'core'
import { app, net } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const icons = new Map<string, Promise<string | null>>()
const LIMIT = 128 * 1024
const DISK_CAP = 256

let diskLoad: Promise<Map<string, string>> | null = null
function cacheFile(): string | null {
  try { return join(app.getPath('userData'), 'site-icons.json') } catch { return null }
}
function loadDisk(): Promise<Map<string, string>> {
  return (diskLoad ??= (async () => {
    const file = cacheFile()
    if (!file) return new Map<string, string>()
    try { return new Map(Object.entries(JSON.parse(await readFile(file, 'utf8')) as Record<string, string>)) }
    catch { return new Map<string, string>() }
  })())
}
async function persist(disk: Map<string, string>): Promise<void> {
  const file = cacheFile()
  if (!file) return
  while (disk.size > DISK_CAP) disk.delete(disk.keys().next().value!)
  await writeJsonFile(file, Object.fromEntries(disk)).catch(() => undefined)
}

export async function siteIcon(origin: string): Promise<string | null> {
  let url: URL
  try { url = new URL(origin) } catch { return null }
  if (url.origin !== origin || url.protocol !== 'https:' || url.username || url.password || url.port) return null
  const held = icons.get(origin)
  if (held) return held
  const disk = await loadDisk()
  const saved = disk.get(origin)
  if (saved) return saved
  const pending = (async () => {
    try {
      const response = await net.fetch(`${origin}/favicon.ico`, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000) })
      if (!response.ok || !response.body || !/^image\/(?:png|x-icon|vnd\.microsoft\.icon|jpeg|webp)(?:;|$)/i.test(response.headers.get('content-type') ?? '') || Number(response.headers.get('content-length')) > LIMIT) { await response.body?.cancel(); return null }
      const chunks: Uint8Array[] = []
      const reader = response.body.getReader()
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.length
          if (size > LIMIT) return null
          chunks.push(value)
        }
      } finally { await reader.cancel() }
      const mime = response.headers.get('content-type')!.split(';', 1)[0]!.toLowerCase()
      return `data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`
    } catch { return null }
  })()
  if (icons.size >= 128) icons.delete(icons.keys().next().value!)
  icons.set(origin, pending)
  void pending.then(value => {
    if (!value) { if (icons.get(origin) === pending) icons.delete(origin); return }
    disk.set(origin, value)
    void persist(disk)
  })
  return pending
}
