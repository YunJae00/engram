import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { chromiumRoots, profileDirs } from './browser-roots.js'
import { firefoxBookmarks, readFirefox } from './firefox-places.js'
import { flog } from './flog.js'
import { managedBookmarkSources } from './managed-bookmarks.js'

interface Bookmark { title: string; url: string; folder: string; folderPath?: string[]; sourceId?: string; sourceName?: string }
const MAX_BYTES = 5_000_000
const MAX_ITEMS = 10_000

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function parseBookmarks(text: string): Bookmark[] {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('Bookmark file is too large')
  const decoded: unknown = JSON.parse(text)
  const parsed: unknown = typeof decoded === 'string' ? JSON.parse(decoded) : decoded
  const managed = Array.isArray(parsed)
  const roots = managed ? { managed: { name: record(parsed.find(item => typeof record(item).toplevel_name === 'string')).toplevel_name ?? 'Managed bookmarks', children: parsed.filter(item => !record(item).toplevel_name) } } : record(record(parsed).roots)
  if (!Object.keys(roots).length) throw new Error('No bookmark folders found')
  const found = new Map<string, Bookmark>()
  let visited = 0
  const visit = (value: unknown, folder: string[], depth: number) => {
    if (++visited > MAX_ITEMS * 3 || depth > 20) throw new Error('Too many bookmarks or nested folders')
    const node = record(value)
    const title = typeof node.name === 'string' ? node.name.slice(0, 300) : ''
    if ((node.type === 'url' || managed) && typeof node.url === 'string' && node.url.length <= 8192) {
      let url: URL
      try { url = new URL(managed && !/^[a-z][a-z\d+.-]*:/i.test(node.url) ? `https://${node.url}` : node.url) } catch { return }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
      const key = JSON.stringify([folder, url.href])
      if (!found.has(key)) found.set(key, { title: title || url.hostname, url: url.href, folder: folder.join(' / '), folderPath: folder })
      if (found.size > MAX_ITEMS) throw new Error('Too many bookmarks')
    } else if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child, title ? [...folder, title] : folder, depth + 1)
    }
  }
  for (const root of Object.values(roots)) visit(root, [], 0)
  return [...found.values()]
}

const PROFILE_BOOKMARK_FILES = ['Bookmarks', 'AccountBookmarks']

async function profiles() {
  const found: { id: string; name: string; files?: string[]; text?: string }[] = []
  for (const root of chromiumRoots()) {
    const managed = await Promise.resolve().then(() => managedBookmarkSources(root.id)).catch((error: unknown) => { flog('bookmarks', `${root.name} managed bookmarks: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`); return [] })
    for (const source of managed) found.push({ ...source, name: `${root.name} · ${source.name}` })
    const state = await readLimited(join(root.userData, 'Local State')).then(text => record(record(JSON.parse(text)).profile).info_cache).catch(() => undefined)
    for (const dir of profileDirs(root.userData)) {
      const files: string[] = []
      for (const name of PROFILE_BOOKMARK_FILES) {
        const file = join(root.userData, dir, name)
        if ((await stat(file).catch(() => null))?.isFile()) files.push(file)
      }
      const profileName = record(record(state)[dir]).name
      const label = typeof profileName === 'string' && profileName.trim() ? profileName.slice(0, 100) : dir === '.' ? 'Default' : dir
      if (files.length) found.push({ id: `${root.id}:${dir === '.' ? 'Default' : dir}`, name: `${root.name} · ${label}`, files })
    }
  }
  return found
}

export async function allBookmarks(): Promise<(Bookmark & { managed: boolean })[]> {
  const found: (Bookmark & { managed: boolean })[] = []
  for (const source of await profiles()) {
    try {
      const texts = source.text !== undefined ? [source.text] : await Promise.all(source.files!.map(readLimited))
      for (const row of texts.flatMap(parseBookmarks)) found.push({ ...row, managed: source.id.includes(':managed') })
    } catch { continue }
  }
  for (const row of await readFirefox(firefoxBookmarks).catch(() => [])) found.push({ ...row, managed: false })
  return found
}

async function readLimited(file: string): Promise<string> {
  if ((await stat(file)).size > MAX_BYTES) throw new Error('Bookmark file is too large')
  return readFile(file, 'utf8')
}

