import { roomOfChannel } from '../shared/place.js'
import { DELETE_CARD } from '../shared/task-waits.js'
import { link, lstat, mkdir, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { AgentTool, VaultPaths } from 'core'
import { renameWithRetry } from 'core'
import type { Ask } from './page-actions.js'

const within = (root: string, path: string) => {
  const tail = relative(root, path)
  return tail === '' || (!tail.startsWith('..') && !isAbsolute(tail))
}
async function actual(path: string): Promise<string> {
  try { return await realpath(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error
    return resolve(await actual(dirname(path)), relative(dirname(path), path))
  }
}

const PLACED_CAP = 2_000
export interface Placed { at: number; by: string }
const placed = new Map<string, Placed>()
export const placedBy = (real: string): Placed | undefined => placed.get(real)

const appFolders = (paths: VaultPaths) => Promise.all([paths.cache, paths.notes, paths.inbox, paths.sources, paths.views].map(actual))

async function placer(paths: VaultPaths) {
  const root = await actual(paths.workspace)
  const own = await appFolders(paths), tasks = await actual(resolve(paths.workspace, 'tasks'))
  const place = async (value: unknown): Promise<string> => {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Each move needs a from and a to path.')
    const path = resolve(root, value)
    const real = resolve(await actual(dirname(path)), path.slice(dirname(path).length + 1))
    if (real === root || !within(root, real) || own.some(folder => within(folder, real) || within(real, folder)) || within(real, tasks)) throw new Error(`Only the person's own files inside ${paths.workspace} can be moved, not Openus's folders: ${value}`)
    return real
  }
  return { root, place }
}

export async function inBoxPath(paths: VaultPaths, value: unknown): Promise<{ root: string; real: string }> {
  const { root, place } = await placer(paths)
  return { root, real: await place(value) }
}

export async function assertFreeTarget(paths: VaultPaths, value: string): Promise<void> {
  const { root, place } = await placer(paths), to = await place(value)
  if (await lstat(to).catch(() => null)) throw new Error(`Nothing was moved: ${relative(root, to)} already exists. Choose another name.`)
}

export function fileMoveTool(paths: VaultPaths, lane: string, assertActive: () => void): AgentTool {
  return {
    name: 'file_move', effect: 'act', acts: false,
    description: 'Move or rename their files and folders by workspace-relative paths, up to 500 at once. Makes folders, never overwrites or deletes, needs no approval.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['moves'], properties: {
      moves: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string' }, to: { type: 'string' } } } },
    } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      assertActive()
      const moves = args['moves']
      if (!Array.isArray(moves) || !moves.length || moves.length > 500) throw new Error('Supply 1 to 500 moves.')
      const { root, place } = await placer(paths)
      const plan: { from: string; to: string; folder: boolean }[] = []
      for (const move of moves) {
        if (!move || typeof move !== 'object') throw new Error('Each move needs a from and a to path.')
        const from = await place((move as Record<string, unknown>)['from']), to = await place((move as Record<string, unknown>)['to'])
        const info = await lstat(from).catch(() => null)
        if (!info || !(info.isFile() || info.isDirectory())) throw new Error(`Not a file or folder: ${relative(root, from)}`)
        if (from === to || within(from, to)) throw new Error(`A folder cannot be moved into itself: ${relative(root, from)}`)
        if (await lstat(to).catch(() => null) || plan.some(one => one.to === to)) throw new Error(`Nothing was moved: ${relative(root, to)} already exists. Choose another name.`)
        if (plan.some(one => one.from === from)) throw new Error(`Listed twice: ${relative(root, from)}`)
        plan.push({ from, to, folder: info.isDirectory() })
      }
      const done: typeof plan = []
      try {
        for (const move of plan) {
          context.signal?.throwIfAborted()
          assertActive()
          await mkdir(dirname(move.to), { recursive: true })
          if (move.folder) { if (await lstat(move.to).catch(() => null)) throw new Error(`${relative(root, move.to)} already exists.`); await renameWithRetry(move.from, move.to) }
          else {
            await link(move.from, move.to)
            try { await unlink(move.from) } catch (error) { await unlink(move.to).catch(() => undefined); throw error }
          }
          done.push(move)
        }
      } catch (error) {
        for (const move of done.reverse()) await renameWithRetry(move.to, move.from).catch(() => undefined)
        throw new Error(`Nothing was moved: ${error instanceof Error ? error.message : String(error)}`)
      }
      for (const move of plan) { placed.delete(move.to); placed.set(move.to, { at: Date.now(), by: roomOfChannel(lane) ?? lane }) }
      while (placed.size > PLACED_CAP) placed.delete(placed.keys().next().value!)
      if ((await Promise.all(plan.map(async move => !!await lstat(move.to).catch(() => null) && !await lstat(move.from).catch(() => null)))).every(Boolean)) context.onObservedAfterAction?.()
      const folders = new Map<string, string[]>()
      for (const move of plan) {
        const folder = relative(root, dirname(move.to)).split(sep).join('/') || '.'
        folders.set(folder, [...(folders.get(folder) ?? []), move.to.slice(dirname(move.to).length + 1)])
      }
      return JSON.stringify({ moved: plan.length, overwritten: 0, deleted: 0, folders: [...folders].map(([folder, files]) => ({ folder, count: files.length, files })) })
    },
  }
}

export interface FileRemoval {
  ask?: Ask
  trash(path: string): Promise<void>
  folders(): string[]
  find(query: string, signal?: AbortSignal): Promise<{ matches: { path: string }[] }>
  place(value: string): Promise<string>
}

export function fileDeleteTool(paths: VaultPaths, removal: FileRemoval, assertActive: () => void): AgentTool {
  const kept = (reason: string, more: object = {}) => JSON.stringify({ deleted: false, reason, ...more })
  return {
    name: 'delete_file', effect: 'act', acts: false,
    description: 'Move one file of theirs to the Trash by name or a find_files place. It asks them itself; no folders.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      assertActive()
      const name = args['name']
      if (typeof name !== 'string' || !name.trim() || name.length > 1024 || name.includes('\0') || Object.keys(args).some(key => key !== 'name')) throw new Error('Supply the name of one file.')
      const given = await removal.place(name.trim())
      let candidates = [given]
      if (!isAbsolute(given)) {
        const parts = given.normalize('NFC').split(/[\\/]+/).filter(Boolean)
        const found = (await removal.find(parts.join(' ').slice(0, 120), context.signal)).matches
        const exact = found.filter(file => { const at = file.path.normalize('NFC').split(/[\\/]+/); return parts.every((part, index) => at[at.length - parts.length + index] === part) })
        candidates = (exact.length ? exact : found).map(file => file.path)
      }
      if (candidates.length !== 1) return kept(candidates.length ? 'several-match' : 'no-match', { matches: candidates.slice(0, 20) })
      const info = await lstat(candidates[0]!).catch(() => null)
      if (!info) return kept('no-match', { matches: [] })
      if (!info.isFile()) return kept('not-a-file')
      const real = await realpath(candidates[0]!), file = basename(real).normalize('NFC')
      const open = await Promise.all([paths.workspace, ...removal.folders()].map(actual))
      const shut = [...await appFolders(paths), await actual(resolve(paths.workspace, 'tasks')), await actual(paths.privateDir)]
      if (!open.some(folder => within(folder, real)) || shut.some(folder => within(folder, real))) return kept('not-their-file', { name: file })
      const said = removal.ask ? await removal.ask({ words: file, url: DELETE_CARD }) : 'cancel'
      if (said !== 'approve') return kept(said === 'later' ? 'not-answered' : 'declined', { name: file })
      context.signal?.throwIfAborted()
      assertActive()
      const now = await lstat(real).catch(() => null)
      if (!now?.isFile() || await realpath(real).catch(() => '') !== real) return kept('changed', { name: file })
      await removal.trash(real)
      return JSON.stringify({ deleted: true, name: file, to: 'trash' })
    },
  }
}
