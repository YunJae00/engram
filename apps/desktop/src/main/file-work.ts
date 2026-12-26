import { createHash, randomUUID } from 'node:crypto'
import { appendFile, link, lstat, mkdir, open, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { artifactHref, fileWorkTools, renameWithRetry, TEXT_FILE_EXTENSIONS, workbookTool, resolveArtifact, findLocalFiles, type VaultPaths, type AgentTool, type TurnStep } from 'core'
import { flog } from './flog.js'
import type { renderTool } from './render-file.js'
import type { Ask } from './page-actions.js'
import { READ_CARD } from './read-card.js'
import { assertFreeTarget, fileDeleteTool, fileMoveTool } from './file-move.js'

const within = (root: string, path: string) => {
  const tail = relative(root, path)
  return tail === '' || (!tail.startsWith('..') && !isAbsolute(tail))
}
const fold = (text: string): string => text.normalize('NFC').toLowerCase().replaceAll('\\', '/')
export function namedBy(said: string | undefined, path: string): boolean {
  if (!said) return false
  const words = fold(said), file = fold(path), name = file.slice(file.lastIndexOf('/') + 1)
  for (let at = words.indexOf(name); at >= 0; at = words.indexOf(name, at + 1)) {
    if (/^([\w/-]|\.\w)/.test(words.slice(at + name.length))) continue
    const written = /[^\s"'`“”‘’()[\]<>,:]*$/.exec(words.slice(0, at))![0].replace(/^[.~]*\/+/, '') + name
    const upTo = words.slice(0, at + name.length)
    for (let cut = file.lastIndexOf('/'); cut >= 0; cut = cut > 0 ? file.lastIndexOf('/', cut - 1) : -1) {
      const tail = file.slice(cut + 1)
      if (!upTo.endsWith(tail)) break
      if (tail.length >= written.length) return true
    }
  }
  return false
}
export const artifactDirectory = (paths: VaultPaths) => join(paths.cache, 'artifacts')

const REVISION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i

export const taskRoot = (paths: VaultPaths) => join(paths.workspace, 'tasks')
export const OUTPUT_BYTES = 50_000_000
const SAVES = /^file_(create_copy|create_workbook|edit_package)$/
export const OUTPUT_EXTENSIONS: ReadonlySet<string> = new Set('.pdf .docx .xlsx .pptx .csv .tsv .md .txt .json .html .png .jpg .jpeg .svg .gif .py .js .ts .sh .ps1 .zip'.split(' '))
export const CORE_OUTPUTS: ReadonlySet<string> = new Set(['.txt', '.md', '.json', '.csv', '.tsv', '.docx', '.pptx', '.xlsx'])
const TEXT_OUTPUTS = new Set([...TEXT_FILE_EXTENSIONS, '.html', '.svg', '.py', '.js', '.ts', '.sh', '.ps1'])
export const kindOf = (name: string) => extname(name).toLowerCase()
const exists = (error: unknown) => (error as NodeJS.ErrnoException).code === 'EEXIST'

function outputName(value: unknown): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,119}$/u.test(value) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value) || !OUTPUT_EXTENSIONS.has(kindOf(value))) throw new Error('Use a plain filename with a supported extension, without directories.')
  return value
}
export const textOutputName = (name: string): boolean => { try { return TEXT_OUTPUTS.has(kindOf(outputName(name))) } catch { return false } }

export async function ensureTaskFolder(paths: VaultPaths, folder: string): Promise<string> {
  await mkdir(taskRoot(paths), { recursive: true })
  const escape = new Error('A bot work folder cannot redirect outside this workspace.')
  if ((await lstat(taskRoot(paths))).isSymbolicLink() || !within(await realpath(paths.workspace), await realpath(taskRoot(paths)))) throw escape
  await writeFile(join(taskRoot(paths), '.gitignore'), '*\n', { flag: 'wx' }).catch((error) => { if (!exists(error)) throw error })
  await mkdir(folder, { recursive: true })
  if ((await lstat(folder)).isSymbolicLink() || !within(await realpath(paths.workspace), await realpath(folder))) throw escape
  return realpath(folder)
}

export async function taskFile(paths: VaultPaths, folder: string, requested: unknown): Promise<string> {
  const outside = new Error('The file must be inside the task folder.')
  if (typeof requested !== 'string' || !requested.trim() || requested.includes('\0')) throw outside
  const path = resolve(folder, requested)
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) throw outside
  const real = await realpath(path)
  if (!within(await realpath(folder), real) || within(await realpath(paths.privateDir).catch(() => resolve(paths.privateDir)), real)) throw outside
  if (info.size > OUTPUT_BYTES) throw new Error('The file is larger than 50 MB.')
  return real
}

export const twinsFile = (paths: VaultPaths, folder: string) => join(paths.cache, 'hand-ins', `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.twins`)
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

interface Placement { source: string; turn?: string; artifact?: string; outputs?: string }
const versionsFile = (handIns: string) => join(handIns, 'previous')
const replacedFile = (handIns: string) => join(handIns, 'replaced')
export async function previousVersions(paths: VaultPaths, id: string): Promise<string[]> {
  const rows = (await readFile(versionsFile(join(paths.cache, 'hand-ins')), 'utf8').catch(() => '')).split('\n').map(line => line.split('\0'))
  const chain: string[] = []
  for (let at = id; chain.length < 20;) {
    const before = rows.filter(row => row[0] === at).at(-1)?.[1]
    if (!before || before === id || chain.includes(before)) break
    chain.push(at = before)
  }
  const found = await Promise.all(chain.map(earlier => storedArtifact(artifactDirectory(paths), earlier).then(() => earlier, () => '')))
  return found.filter(Boolean)
}
const madeFrom = (tool: string, args: Record<string, unknown>, cwd: string): string => {
  if (tool === 'file_create_copy' && typeof args.fromPath === 'string') return `path\0${resolve(cwd, args.fromPath)}`
  if (tool === 'file_create_copy' && typeof args.content === 'string') return 'content'
  const input = [args.source, args.sourcePath, args.path].find(value => typeof value === 'string') as string | undefined
  return `${tool}\0${input ? resolve(cwd, input) : tool === 'file_create_workbook' && typeof args.name === 'string' ? `name\0${args.name.toLowerCase()}` : sha(JSON.stringify(args))}`
}

export async function placeInTask(folder: string, name: string, data: Buffer, record?: string, made?: Placement): Promise<string> {
  outputName(name)
  const tmp = join(folder, `.${randomUUID()}.tmp`), dot = name.lastIndexOf('.'), source = JSON.stringify(made?.source ?? null)
  const note = async (path: string) => { if (record) await mkdir(dirname(record), { recursive: true }).then(() => appendFile(record, `${sha(data)}\0${path}\0${made?.turn ?? ''}\0${source}\0${made?.artifact ?? ''}\n`)).catch(error => flog('file-work', `twin not recorded: ${error instanceof Error ? error.message : String(error)}`)) }
  const spot = (count: number) => join(folder, count === 1 ? name : `${name.slice(0, dot)} (${count})${name.slice(dot)}`)
  const rows = record && made ? (await readFile(record, 'utf8').catch(() => '')).split('\n').map(line => line.split('\0')) : []
  const last = (at: string) => rows.filter(line => line[1] === at).at(-1)
  const retire = async (was: string | undefined, whole: boolean) => {
    if (!record || !made?.artifact || !was || was === made.artifact) return
    const others = whole ? await readdir(dirname(record)).then(names => Promise.all(names.filter(file => file.endsWith('.twins') && file !== basename(record)).map(file => readFile(join(dirname(record), file), 'utf8'))), () => null) : null
    if (made.outputs && others && !others.some(rows => rows.includes(`\0${was}\n`))) await resolveOutput(made.outputs, was).then(unlink).then(() => appendFile(replacedFile(dirname(record)), `${was}\0${made.artifact}\n`)).catch(error => flog('file-work', `earlier version not removed: ${error instanceof Error ? error.message : String(error)}`))
    else await appendFile(versionsFile(dirname(record)), `${made.artifact}\0${was}\n`).catch(error => flog('file-work', `version not recorded: ${error instanceof Error ? error.message : String(error)}`))
  }
  const edited = made?.source.startsWith('file_edit_package\0') ? await realpath(made.source.split('\0')[1]!).catch(() => made.source.split('\0')[1]!) : ''
  const target = !edited ? undefined : last(edited) ? edited : rows.filter(row => row[4] === basename(edited)).map(row => row[1]!).filter(path => last(path)?.[4] === basename(edited)).at(-1)
  const plainName = (file: string) => basename(file).replace(/ \(\d+\)(?=\.[^.]+$)/, '').normalize('NFC').toLowerCase()
  await writeFile(tmp, data, { flag: 'wx' })
  try {
    if (target && dirname(target) === folder && plainName(target) === plainName(name)) {
      const held = await readFile(target).catch(() => null), [hash, , , , was] = last(target)!
      if (held?.equals(data)) return target
      if (held && hash === sha(held)) {
        await renameWithRetry(tmp, target)
        await note(target)
        await retire(was, true)
        return target
      }
    }
    for (let count = 1; count < 100; count += 1) {
      const path = spot(count)
      try {
        await link(tmp, path)
        await note(path)
        return path
      } catch (error) {
        if (!exists(error)) throw error
        const info = await lstat(path)
        if (!info.isFile()) continue
        const held = await readFile(path)
        if (held.equals(data)) return path
        if (!record || !made) continue
        const [hash, , turn, from, was] = last(path) ?? []
        if (hash !== sha(held) || !from) continue
        const copies = (value: string) => value.startsWith('"path\\u0000')
        if (from !== source && (edited || !(made.turn && turn && turn !== made.turn && !(copies(from) && copies(source))))) continue
        if (from !== source && Array.from({ length: 99 }, (_, at) => spot(at + 1)).some(other => other !== path && last(other)?.[3] === source)) continue
        await renameWithRetry(tmp, path)
        await note(path)
        await retire(was, !!made.turn && turn === made.turn)
        return path
      }
    }
    throw new Error('Too many files in the task folder share this name.')
  } finally { await unlink(tmp).catch(() => undefined) }
}

const placeTwin = async (paths: VaultPaths, folder: string, name: string, data: Buffer, made: Placement) => { const real = await ensureTaskFolder(paths, folder); return placeInTask(real, name, data, twinsFile(paths, real), { ...made, outputs: artifactDirectory(paths) }) }

export function freeName(base: string, held: (name: string) => boolean): string {
  for (let count = 1; ; count++) {
    const free = count === 1 ? base : `${basename(base, extname(base))}-${count}${extname(base)}`
    if (!held(free.toLowerCase())) return free
  }
}

export async function saveOutput(directory: string, name: string, data: Buffer) {
  outputName(name)
  if (data.length > OUTPUT_BYTES) throw new Error('Generated output exceeds 50 MB.')
  if (kindOf(name) === '.png' && data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('The output is not a PNG image.')
  if (kindOf(name) === '.pdf' && data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('The output is not a PDF document.')
  await mkdir(directory, { recursive: true })
  const root = await realpath(directory)
  const hash = createHash('sha256').update(name).update(data).digest('hex')
  const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}-${name}`
  const path = join(root, id)
  try {
    const handle = await open(path, 'wx')
    try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
  } catch (error) { if (!exists(error)) throw error }
  if (await resolveOutput(root, id) !== path) throw new Error('The output path changed.')
  const actual = await readFile(path)
  if (!actual.equals(data)) throw new Error('Output readback did not match. Do not retry the write; inspect the output first.')
  return { artifact: id, path, link: `engram-artifact:${id}`, markdownLink: `[${name}](engram-artifact:${artifactHref(id)})`, sha256: createHash('sha256').update(actual).digest('hex'), bytes: actual.length, originalUnchanged: true, completeReadback: true }
}

export async function resolveOutput(directory: string, value: unknown): Promise<string> {
  if (typeof value !== 'string' || !REVISION.test(value)) throw new Error('Invalid artifact.')
  try { outputName(value.slice(37)) } catch { throw new Error('Invalid artifact.') }
  const root = await realpath(directory)
  const path = await realpath(join(root, value)).catch(() => '')
  if (!path || relative(root, path) !== value || !(await stat(path)).isFile()) throw new Error('Artifact is outside this chat.')
  return path
}
const storedArtifact = (directory: string, id: unknown) => resolveOutput(directory, id).catch(() => resolveArtifact(directory, id))
export const findArtifact = (directory: string, id: unknown) => storedArtifact(directory, id).catch(async error => {
  const rows = (await readFile(replacedFile(join(dirname(directory), 'hand-ins')), 'utf8').catch(() => '')).split('\n').map(line => line.split('\0'))
  let now = id
  for (let hops = 0; hops < 50; hops += 1) { const next = rows.filter(row => row[0] === now).at(-1)?.[1]; if (!next) break; now = next }
  if (now === id) throw error
  return storedArtifact(directory, now)
})

export async function linkedOutputs(directory: string, history: { role: string; text: string }[] | undefined, every = false): Promise<{ name: string; path: string }[]> {
  const latest = new Map<string, string>()
  for (const turn of history ?? []) {
    if (turn.role !== 'assistant') continue
    for (const match of turn.text.matchAll(/\]\(engram-artifact:([^\s)]+)\)/g)) {
      let id: string
      try { id = decodeURIComponent(match[1]!) } catch { continue }
      const name = id.replace(REVISION, '')
      latest.delete(every ? id : name)
      latest.set(every ? id : name, id)
    }
  }
  const found: { name: string; path: string }[] = []
  for (const id of [...latest.values()].slice(-40)) {
    try { found.push({ name: id.replace(REVISION, ''), path: await findArtifact(directory, id) }) } catch {}
  }
  return found
}
const MAKES = /^(file_create_copy|file_create_workbook|file_edit_package|render_file)$/

export function latestResultOutputs(steps: TurnStep[]): { name: string; path: string; after: number }[] {
  const latest = new Map<string, { name: string; path: string; after: number }>()
  for (const [after, step] of steps.entries()) {
    if (step.seeded || !MAKES.test(step.tool) || typeof step.args.name !== 'string') continue
    let made: { error?: unknown; ok?: unknown; path?: unknown; sha256?: unknown } | null
    try { made = JSON.parse(step.observation) as typeof made } catch { continue }
    if (!made || made.error || made.ok === false || typeof made.path !== 'string' || typeof made.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(made.sha256)) continue
    latest.set(step.args.name, { name: step.args.name, path: made.path, after })
  }
  return [...latest.values()]
}

const USER_FOLDERS = ['documents', 'desktop', 'downloads'] as const
const PLACE_ARGS = ['path', 'sourcePath', 'fromPath', 'source', 'from', 'to']
const PLACE_FACTS = ['path', 'taskPath', 'folder', 'matches', 'handedInFrom']

export async function placeLabels(places: readonly (readonly [path: string, label: string])[]) {
  const table = (await Promise.all(places.map(async ([path, label]) => [...new Set([path, await realpath(path).catch(() => path)])].map(root => [root, label] as const)))).flat().sort((a, b) => b[0].length - a[0].length)
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const show = async (value: string): Promise<string> => {
    if (isAbsolute(value)) return value
    for (const [root, label] of table) {
      const rest = !label ? value : value === label ? '' : value.startsWith(`${label}/`) ? value.slice(label.length + 1) : undefined
      if (rest !== undefined && await lstat(join(root, rest)).catch(() => null)) return join(root, rest)
    }
    return value
  }
  const hide = (text: string): string => table.reduce((told, [root, label]) => told.replace(new RegExp(`${literal(root)}(?:(${literal(sep)})|(?![\\p{L}\\p{N}_-]))`, 'gu'), (_, cut?: string) => cut ? label && `${label}/` : label || '.'), text)
  const hidden = (value: unknown, place: boolean): unknown => typeof value === 'string' ? place ? hide(value) : value
    : Array.isArray(value) ? value.map(one => hidden(one, place))
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, hidden(inner, PLACE_FACTS.includes(key))])) : value
  return {
    show,
    told(text: string): string {
      let facts: unknown
      try { facts = JSON.parse(text) } catch { return hide(text) }
      const told = JSON.stringify(hidden(facts, false))
      return told === JSON.stringify(facts) ? text : told
    },
    async args(given: Record<string, unknown>): Promise<Record<string, unknown>> {
      const placed = (one: Record<string, unknown>) => Promise.all(Object.entries(one).map(async ([key, value]) => [key, typeof value === 'string' && PLACE_ARGS.includes(key) ? await show(value) : value] as const)).then(Object.fromEntries) as Promise<Record<string, unknown>>
      const moves = given['moves']
      return { ...await placed(given), ...(Array.isArray(moves) ? { moves: await Promise.all(moves.map(move => move && typeof move === 'object' ? placed(move as Record<string, unknown>) : move)) } : {}) }
    },
  }
}

export function taskOutputs(paths: VaultPaths, folder?: () => Promise<string | undefined>, made?: Set<string>, turn?: string) {
  return {
    async held(): Promise<Set<string>> { const task = await folder?.(); return new Set(task ? (await readdir(task).catch(() => [] as string[])).map(file => file.normalize('NFC').toLowerCase()) : []) },
    async save(name: string, data: Buffer): Promise<Record<string, unknown>> {
      const receipt = await saveOutput(artifactDirectory(paths), name, data)
      made?.add(receipt.path)
      const task = await folder?.()
      if (!task) return receipt
      try { return { ...receipt, taskPath: await placeTwin(paths, task, name, data, { source: 'composed', turn, artifact: receipt.artifact }) } }
      catch (error) { flog('file-work', `no task copy: ${error instanceof Error ? error.message : String(error)}`); return receipt }
    },
  }
}

export interface ReadConsent { ask?: Ask; korean?: () => boolean; made?: ReadonlySet<string>; turn?: string }

export interface FileHost {
  app: { getPath(name: typeof USER_FOLDERS[number] | 'home'): string }
  trash?(path: string): Promise<void>
  assertDesktopTurnNotStopped(lane: string): void
  fitImage?(image: { data: string; mimeType: string }): { data: string; mimeType: string }
  renderTool?: typeof renderTool
}

export function botFileTools(paths: VaultPaths, lane: string, attachedPaths: string[] = [], handInRoots: string[] = [], consent: ReadConsent = {}, host: FileHost) {
  const { app, assertDesktopTurnNotStopped, fitImage, renderTool, trash } = host
  const approved = new Set(attachedPaths)
  const directory = artifactDirectory(paths), folder = handInRoots[0]
  const active = () => assertDesktopTurnNotStopped(lane)
  const placement = (tool: string, args: Record<string, unknown>): Placement => ({ source: madeFrom(tool, args, folder!), turn: consent.turn })
  const save = async (name: string, data: Buffer, made: Placement) => {
    const receipt = await saveOutput(directory, name, data)
    approved.add(receipt.path)
    return { ...receipt, taskPath: await placeTwin(paths, folder!, name, data, { ...made, artifact: receipt.artifact }) }
  }
  const createWide = async (args: Record<string, unknown>): Promise<string> => {
    const name = outputName(args.name)
    if (args.sourcePath !== undefined || args.expectedSha256 !== undefined) throw new Error('Revisions by source are for text and Office files.')
    if ((typeof args.content === 'string') === (typeof args.fromPath === 'string')) throw new Error('Supply exactly one of content or fromPath.')
    let data: Buffer
    if (typeof args.content === 'string') {
      if (!TEXT_OUTPUTS.has(kindOf(name))) throw new Error('Build this kind of file in the task folder and hand it in with fromPath.')
      data = Buffer.from(args.content, 'utf8')
      if (data.length > 8_000_000 || args.content.includes('\0') || data.toString('utf8') !== args.content) throw new Error('Content must be valid text up to 8 MB.')
    } else {
      const source = await taskFile(paths, await ensureTaskFolder(paths, folder!), args.fromPath)
      if (kindOf(source) !== kindOf(name)) throw new Error('The name must keep the file\'s extension.')
      data = await readFile(source)
    }
    active()
    return JSON.stringify(await save(name, data, placement('file_create_copy', args)))
  }
  const ownRoots = async (): Promise<string[]> => {
    const realTaskRoot = await realpath(taskRoot(paths)).catch(() => '')
    const own = await Promise.all(handInRoots.map(root => ensureTaskFolder(paths, root).then(real => realTaskRoot && within(realTaskRoot, real) ? real : '', () => '')))
    return own.filter(Boolean)
  }
  const assertReadable = async (path: string) => {
    if (within(await realpath(paths.privateDir), path)) throw new Error('Private vault files are not available to the agent.')
  }
  const mover = folder ? fileMoveTool(paths, lane, active) : undefined
  const findFiles = async (query: string, signal?: AbortSignal) => {
    const found = await findLocalFiles([paths.workspace, ...USER_FOLDERS.map((dir) => app.getPath(dir))], paths.privateDir, query, signal)
    return { ...found, matches: found.matches.filter(file => !within(paths.cache, file.path) && !within(join(paths.workspace, 'tasks'), file.path)) }
  }
  let labels: ReturnType<typeof placeLabels> | undefined
  let told = (text: string): string => text
  const places = () => labels ??= placeLabels([[paths.workspace, ''], ...(folder ? [[folder, '.'] as const] : []), [app.getPath('home'), '~'], ...USER_FOLDERS.map(dir => [app.getPath(dir), `~/${dir[0]!.toUpperCase()}${dir.slice(1)}`] as const)]).then(made => { told = made.told; return made })
  const make = async (tool: AgentTool, args: Record<string, unknown>, context: Parameters<AgentTool['run']>[1]): Promise<string> => {
    if (tool.name === 'file_create_copy' && folder && typeof args.name === 'string' && OUTPUT_EXTENSIONS.has(kindOf(args.name)) && !CORE_OUTPUTS.has(kindOf(args.name))) return createWide(args)
    const result = await tool.run(args, context)
    if (!SAVES.test(tool.name)) return result
    const output = JSON.parse(result)
    if (output.completeReadback !== true || typeof output.path !== 'string') return result
    approved.add(output.path)
    if (!folder) return result
    try { return JSON.stringify({ ...output, taskPath: await placeTwin(paths, folder, basename(output.path).replace(REVISION, ''), await readFile(output.path), { ...placement(tool.name, args), artifact: basename(output.path) }) }) }
    catch (error) { flog('file-work', `no task copy: ${error instanceof Error ? error.message : String(error)}`); return result }
  }
  return [...fileWorkTools({
    directory: artifactDirectory(paths),
    handInRoots: ownRoots,
    outputs: () => approved,
    assertActive: active,
    assertReadable,
    box: paths.workspace,
    findFiles,
    approveRead: async (path, signal) => {
      signal?.throwIfAborted()
      await assertReadable(path)
      if ((approved.has(path) || consent.made?.has(path)) && await realpath(path) === path) return true
      const real = await realpath(path)
      if ((await ownRoots()).some(root => within(root, real))) return true
      const roots = await Promise.all(USER_FOLDERS.map(name => realpath(app.getPath(name)).catch(() => '')))
      if (roots.some(root => root && within(root, real))) return true
      const [workspace, cache] = await Promise.all([realpath(paths.workspace).catch(() => ''), realpath(paths.cache).catch(() => resolve(paths.cache))])
      if (folder && workspace && within(workspace, real) && !within(cache, real) && !within(join(workspace, 'tasks'), real)) return true
      if (!consent.ask) return false
      const words = consent.korean?.()
        ? `이 파일을 읽어도 될까요? 내용이 연결된 AI에 전달돼요. 원본 파일은 바뀌지 않아요.\n${path}`
        : `Read this file? Its contents go to your connected AI. The original file is not changed.\n${path}`
      const verdict = await consent.ask({ words, url: `${pathToFileURL(real).href}${READ_CARD}` })
      signal?.throwIfAborted()
      assertDesktopTurnNotStopped(lane)
      if (verdict !== 'approve' && verdict !== 'always') return false
      approved.add(path)
      return true
    },
  }), workbookTool(directory, active), ...(folder && mover ? [mover, ...(renderTool ? [renderTool({ folder: () => ensureTaskFolder(paths, folder), source: async (path) => taskFile(paths, await ensureTaskFolder(paths, folder), path), save: (name, data, args) => save(name, data, placement('render_file', args)), assertActive: active })] : [])] : []), ...(trash ? [fileDeleteTool(paths, { ...(consent.ask ? { ask: consent.ask } : {}), trash, folders: () => USER_FOLDERS.map(dir => app.getPath(dir)), find: findFiles, place: async value => (await places()).show(value) }, active)] : [])].map((tool): AgentTool => ({ ...tool, told: text => told(text), ...(tool.runRich ? { runRich: async (given, context) => {
    assertDesktopTurnNotStopped(lane)
    const outcome = await tool.runRich!(await (await places()).args(given), context)
    return outcome.image && fitImage ? { ...outcome, image: fitImage(outcome.image) } : outcome
  } } : {}), run: async (given, context) => {
    assertDesktopTurnNotStopped(lane)
    const args = await (await places()).args(given)
    const place = typeof args.name === 'string' ? args.name : ''
    if (!mover || !MAKES.test(tool.name) || basename(place) === place) return make(tool, args, context)
    await assertFreeTarget(paths, place)
    const out = await make(tool, { ...args, name: basename(place) }, context), made = JSON.parse(out) as { taskPath?: unknown }
    if (typeof made.taskPath !== 'string') return out
    const placed = JSON.parse(await mover.run({ moves: [{ from: made.taskPath, to: place }] }, context))
    return JSON.stringify({ ...made, taskPath: undefined, placed })
  } }))
}
