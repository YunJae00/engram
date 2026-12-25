import { createHash } from 'node:crypto'
import { mkdir, open, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
import type { AgentTool, AgentToolContext } from './agent-loop.js'
import { documentTools, DOCUMENT_BYTES, DOCUMENT_EXTENSIONS } from './document-tools.js'
import { calculationTool } from './work-calculation.js'
import { extractDocumentText } from './capture/doc-extract.js'
import { readPackage, validatePackage } from './document-package.js'

const MAX_BYTES = 20_000_000
const CONTENT_BYTES = 8_000_000
const MAX_CHARS = 24_000
export const TEXT_FILE_EXTENSIONS = ['.txt', '.md', '.json', '.csv', '.tsv']
const TEXT = new Set(TEXT_FILE_EXTENSIONS)
const SCRIPTS = new Set(['.py', '.js', '.ts', '.sh', '.ps1'])
const DOCUMENTS = new Set([...DOCUMENT_EXTENSIONS, '.pdf', '.hwpx'])
const IMAGES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'], ['.gif', 'image/gif']])
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const key = { type: 'string', minLength: 1, maxLength: 1024 }
const schema = (properties: object, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required })

interface TableValidation {
  format: string
  valid: boolean
  rows: number
  columns: number
  error?: { row: number; column: number; message: string }
}

export function validateTextTable(content: string, name: string): TableValidation | undefined {
  const extension = extname(name).toLowerCase()
  if (extension !== '.csv' && extension !== '.tsv') return undefined
  const format = extension.slice(1)
  const delimiter = extension === '.tsv' ? '\t' : ','
  let rows = 0, columns = 0, column = 1, field = '', state: 'plain' | 'quoted' | 'closed' = 'plain'
  const fail = (message: string, atColumn = column): TableValidation => ({
    format, valid: false, rows, columns, error: { row: rows + 1, column: atColumn, message },
  })
  const finishCell = () => {
    field = ''; state = 'plain'
  }
  const finishRow = () => {
    finishCell()
    if (rows === 0) columns = column
    else if (column !== columns) return fail(`Expected ${columns} columns but found ${column}. Quote cells containing ${format === 'csv' ? 'commas' : 'tabs'} and keep every row the same width.`, Math.min(column, columns) + 1)
    rows++; column = 1
    return undefined
  }
  for (let index = content.startsWith('\uFEFF') ? 1 : 0; index < content.length; index++) {
    const character = content[index]
    if (state === 'quoted') {
      if (character !== '"') field += character
      else if (content[index + 1] === '"') { field += '"'; index++ }
      else state = 'closed'
    } else if (character === delimiter) {
      finishCell()
      column++
    } else if (character === '\r' || character === '\n') {
      const invalid = finishRow()
      if (invalid) return invalid
      if (character === '\r' && content[index + 1] === '\n') index++
    } else if (state === 'closed') {
      return fail('Unexpected text after a closing quote. Follow it with a delimiter or newline; escape an embedded quote as "".')
    } else if (character === '"') {
      if (field) return fail('Unexpected quote in an unquoted cell. Quote the whole cell and escape embedded quotes as "".')
      state = 'quoted'
    } else field += character
  }
  if (state === 'quoted') return fail('Unclosed quoted cell. Add its closing quote and escape embedded quotes as "".')
  if (field || column > 1 || state === 'closed') {
    const invalid = finishRow()
    if (invalid) return invalid
  }
  return { format, valid: true, rows, columns }
}

export interface FileFound {
  path: string
  name: string
  folder: string
  modified?: string
}
export interface FileSearchResult { matches: FileFound[]; limited: boolean }

interface FileWorkOptions {
  directory: string
  approveRead(path: string, signal?: AbortSignal): Promise<boolean>
  assertReadable?(path: string): Promise<void>
  assertActive?(): void
  findFiles?(query: string, signal?: AbortSignal): Promise<FileSearchResult>
  box?: string
  handInRoots?: string[] | (() => Promise<string[]>)
  outputs?(): Iterable<string>
}

function nameOf(value: unknown, document = false, media = false): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{N}_. ()-]{0,119}$/u.test(value)
    || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value) || !(TEXT.has(extname(value).toLowerCase()) || document && DOCUMENT_EXTENSIONS.includes(extname(value).toLowerCase()) || media && ['.png', '.mp4', '.webm'].includes(extname(value).toLowerCase()))) {
    throw new Error('Use a plain filename ending in .txt, .md, .json, .csv or .tsv, without directories.')
  }
  return value
}

export const artifactHref = (id: string): string => encodeURIComponent(id).replace(/\(/g, '%28').replace(/\)/g, '%29')

export async function saveArtifact(directory: string, name: string, data: Buffer, signal?: AbortSignal, media = false) {
  nameOf(name, true, media)
  if (data.length > (media ? 32_000_000 : DOCUMENT_EXTENSIONS.includes(extname(name).toLowerCase()) ? DOCUMENT_BYTES : CONTENT_BYTES)) throw new Error('Generated output exceeds its size limit.')
  if (media && (name.endsWith('.png') ? data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' : name.endsWith('.mp4') ? data.length < 12 || data.subarray(4, 8).toString('ascii') !== 'ftyp' : name.endsWith('.webm') ? data.subarray(0, 4).toString('hex') !== '1a45dfa3' : true)) throw new Error('Invalid evidence media.')
  const tableValidation = ['.csv', '.tsv'].includes(extname(name).toLowerCase()) ? validateTextTable(textOf(data, name), name) : undefined
  if (tableValidation?.error) {
    const { row, column, message } = tableValidation.error
    throw new Error(`${tableValidation.format.toUpperCase()} row ${row}, column ${column}: ${message} No output was written.`)
  }
  if (tableValidation) {
    const XLSX = await import('xlsx')
    const table = XLSX.read(textOf(data, name), { type: 'string', raw: true, ...(tableValidation.format === 'tsv' ? { FS: '\t' } : {}) })
    for (const sheet of Object.values(table.Sheets)) for (const [key, value] of Object.entries(sheet)) {
      if (key.startsWith('!')) continue
      const text = String((value as { v?: unknown }).v ?? '')
      if (/^[\s]*[=+@-]/.test(text) && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text.trim())) {
        const cell = XLSX.utils.decode_cell(key)
        throw new Error(`CSV/TSV formula-like cells are not safe to export (spreadsheet row ${cell.r + 1}, column ${cell.c + 1}). Use literal text or the restricted workbook formula tool. No output was written.`)
      }
    }
  }
  signal?.throwIfAborted()
  await mkdir(directory, { recursive: true })
  const root = await realpath(directory)
  const hash = createHash('sha256').update(name).update(data).digest('hex')
  const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}-${name}`
  const path = join(root, id)
  try {
    const handle = await open(path, 'wx')
    try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  if (await resolveArtifact(root, id) !== path) throw new Error('The output path changed.')
  const actual = await boundedRead(path, signal, data.length)
  if (!actual.equals(data)) throw new Error('Output readback did not match. Do not retry the write; inspect the output first.')
  signal?.throwIfAborted()
  return { artifact: basename(path), path, link: `engram-artifact:${basename(path)}`, markdownLink: `[${name}](engram-artifact:${artifactHref(basename(path))})`, sha256: digest(actual), bytes: actual.length, originalUnchanged: true, completeReadback: true, ...(tableValidation ? { tableValidation } : {}) }
}

export async function readArtifact(directory: string, id: string, signal?: AbortSignal): Promise<Buffer> {
  id = artifactId(id)
  const path = await resolveArtifact(directory, id)
  const data = await boundedRead(path, signal, 32_000_000)
  const hash = createHash('sha256').update(id.slice(37)).update(data).digest('hex')
  if (id.slice(0, 36).replaceAll('-', '') !== hash.slice(0, 32)) throw new Error('Artifact content changed. Recreate and review it before sharing.')
  return data
}

async function boundedRead(path: string, signal?: AbortSignal, limit = MAX_BYTES): Promise<Buffer> {
  signal?.throwIfAborted()
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (await realpath(path) !== path) throw new Error('The approved file target changed. No content was read.')
    if (!info.isFile() || info.size > limit) throw new Error(`File exceeds its supported size (${Math.round(limit / 1_000_000)} MB).`)
    const buffer = Buffer.alloc(info.size + 1)
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      signal?.throwIfAborted()
      const next = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
      if (!next.bytesRead) break
      bytesRead += next.bytesRead
    }
    signal?.throwIfAborted()
    if (bytesRead > limit) throw new Error('The file grew beyond the supported size.')
    const after = await handle.stat()
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || bytesRead !== info.size) throw new Error('File changed while being read. Observe it again before editing.')
    return buffer.subarray(0, bytesRead)
  } finally { await handle.close() }
}

function textOf(data: Buffer, name: string): string {
  const content = new TextDecoder('utf-8', { fatal: true }).decode(data)
  if (content.includes('\0')) throw new Error('Binary content is not supported by the text-file tools.')
  if (extname(name).toLowerCase() === '.json') JSON.parse(content)
  return content
}

export function fileWorkTools(options: FileWorkOptions): AgentTool[] {
  const inputs = new Map<string, { path: string; sha256: string }>()
  const saved: string[] = []
  let declined = false
  const readSource = async (requested: string, signal?: AbortSignal, revision?: string) => {
    options.assertActive?.()
    signal?.throwIfAborted()
    if (declined) throw new Error('File access was declined for this turn. Do not ask again or use another tool to bypass it.')
    if (revision !== undefined && inputs.get(requested)?.sha256 !== revision) throw new Error('Read the approved source again; its revision is missing or changed. No output was written.')
    if (!inputs.has(requested) && !await options.approveRead(requested, signal)) {
      declined = true
      throw new Error('File access was declined. No file content was read.')
    }
    signal?.throwIfAborted()
    options.assertActive?.()
    const path = await realpath(requested)
    if (inputs.has(requested) && path !== requested) throw new Error('The approved file target changed. No content was read.')
    await options.assertReadable?.(path)
    const data = await boundedRead(path, signal, DOCUMENT_EXTENSIONS.includes(extname(path).toLowerCase()) ? DOCUMENT_BYTES : MAX_BYTES)
    const sha256 = digest(data)
    if (revision !== undefined && sha256 !== revision) throw new Error('The source revision changed. No output was written.')
    inputs.set(path, { path, sha256 })
    return { path, names: fileNames(path), data, sha256 }
  }
  const save = async (name: string, data: Buffer, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    options.assertActive?.()
    const result = await saveArtifact(options.directory, name, data, signal)
    inputs.set(result.path, { path: result.path, sha256: result.sha256 })
    saved.push(result.path)
    return result
  }
  const inspectText = (content: string, sha256: string, bytes: number, path: string, offset = 0) => {
    const tableValidation = validateTextTable(content, path)
    const words = content.trim() ? content.trim().split(/\s+/).length : 0
    return { sha256, bytes, characters: content.length, words, lines: (content.match(/\n/g)?.length ?? 0) + (content && !content.endsWith('\n') ? 1 : 0), offset,
      content: content.slice(offset, offset + MAX_CHARS), truncated: content.length > offset + MAX_CHARS,
      nextOffset: content.length > offset + MAX_CHARS ? offset + MAX_CHARS : null,
      ...(tableValidation ? { tableValidation } : {}),
      state: 'saved file only; unsaved application content is not observed' }
  }
  const inspect = (data: Buffer, path: string, offset = 0) => inspectText(textOf(data, path), digest(data), data.length, path, offset)
  const inside = (root: string, path: string) => { const rel = relative(root, path); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) }
  const handIn = async (requested: unknown, name: string, signal?: AbortSignal) => {
    options.assertActive?.()
    signal?.throwIfAborted()
    const listed = typeof options.handInRoots === 'function' ? await options.handInRoots() : options.handInRoots ?? []
    const roots = await Promise.all(listed.map((root) => realpath(root)))
    if (typeof requested !== 'string' || !isAbsolute(requested) || !roots.length) throw new Error('fromPath must be an absolute path inside the task folder.')
    const path = await realpath(requested)
    if (!roots.some((root) => inside(root, path))) throw new Error('fromPath must point inside the task folder; other files are read with file_read and copied by content.')
    await options.assertReadable?.(path)
    const ext = extname(name).toLowerCase()
    if (extname(path).toLowerCase() !== ext) throw new Error('The deliverable name must keep the file\'s extension.')
    const data = await boundedRead(path, signal, DOCUMENT_BYTES)
    let sheets: { sheet: string }[] | undefined
    if (DOCUMENT_EXTENSIONS.includes(ext)) {
      validatePackage(await readPackage(data, signal), ext)
      if (ext === '.xlsx') sheets = (await import('xlsx')).read(data, { type: 'buffer', bookSheets: true }).SheetNames.map((sheet) => ({ sheet }))
    } else textOf(data, name)
    return { data, sheets }
  }
  const locate = async (given: string, signal?: AbortSignal): Promise<string> => {
    if (isAbsolute(given)) return given
    const own = [...options.outputs?.() ?? [], ...saved].filter((path) => ARTIFACT_PREFIX.test(basename(path)) && displayName(basename(path)) === given)
    if (own.length) return own.at(-1)!
    if (!options.findFiles) throw new Error(UNREADABLE)
    options.assertActive?.()
    const parts = given.normalize('NFC').split(/[\\/]+/).filter(Boolean)
    if (!parts.length || given.length > 120 || given.includes('\0')) throw new Error(UNREADABLE)
    const boxed = options.box && !parts.includes('..') ? join(options.box, ...parts) : undefined
    if (boxed && await stat(boxed).then(file => file.isFile(), () => false)) return boxed
    const found = await options.findFiles(parts.join(' '), signal)
    const hits = found.matches.filter((file) => {
      const at = [...file.folder.normalize('NFC').split(/[\\/]+/), file.name.normalize('NFC')]
      return parts.every((part, index) => at[at.length - parts.length + index] === part)
    })
    if (hits.length === 1) return hits[0]!.path
    throw new Error(hits.length ? `${hits.length} saved files have that name. Read the one meant by its path: ${hits.map((file) => file.path).join(' | ')}` : `No saved file is named ${given}${found.limited ? ' in the folders searched so far' : ''}. find_files searches by words in a name.`)
  }
  const readFile = async (args: Record<string, unknown>, context: AgentToolContext): Promise<{ text: string; image?: { data: string; mimeType: string } }> => {
    if (Object.keys(args).some((key) => !['path', 'offset'].includes(key))) throw new Error('Unsupported file-read argument.')
    const given = args['path']
    const ext = typeof given === 'string' ? extname(given).toLowerCase() : ''
    if (typeof given !== 'string' || !(TEXT.has(ext) || SCRIPTS.has(ext) || DOCUMENTS.has(ext) || IMAGES.has(ext))) throw new Error(UNREADABLE)
    const offset = args['offset'] ?? 0
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new Error('Invalid file offset.')
    const { path, names, data, sha256 } = await readSource(await locate(given, context.signal), context.signal)
    context.onSources?.(names)
    if (IMAGES.has(ext)) {
      const mimeType = IMAGES.get(ext)!
      return { text: JSON.stringify({ path, sha256, bytes: data.length, mimeType, note: 'A picture: a brain that can see receives it with this reading; the text alone has no pixels.' }), image: { data: data.toString('base64'), mimeType } }
    }
    if (TEXT.has(ext) || SCRIPTS.has(ext)) return { text: JSON.stringify({ path, ...inspect(data, path, offset as number) }) }
    const extracted = await extractDocumentText(path, { unbounded: true, bytes: data, signal: context.signal })
    context.signal?.throwIfAborted()
    if (extracted === null) throw new Error('No readable text could be extracted from this document.')
    return { text: JSON.stringify({ path, ...inspectText(extracted, sha256, data.length, path, offset as number), extracted: 'text only; layout, pictures and formulas are not included; spreadsheet values may be cached, not recalculated' }) }
  }
  return [
    calculationTool(options.assertActive),
    {
      name: 'file_read', effect: 'read', acts: false,
      description: 'Read a saved file by its name or path: text, CSV and scripts as they are; DOCX, PPTX, XLSX, PDF, HWPX as text; images as pictures. Up to 20 MB, in pages by offset until nextOffset is null.',
      argsSchema: schema({ path: key, offset: { type: 'integer', minimum: 0 } }, ['path']),
      run: async (args, context) => (await readFile(args, context)).text,
      runRich: readFile,
    },
    {
      name: 'file_create_copy', effect: 'act', acts: true,
      description: 'Save a new text, CSV or JSON file in the output folder and read it back; sourcePath and expectedSha256 revise a read file as a copy. Returns its link.',
      argsSchema: schema({ name: key, content: { type: 'string', maxLength: CONTENT_BYTES }, sourcePath: key, expectedSha256: key, fromPath: key }, ['name']),
      async run(args, context) {
        if (Object.keys(args).some((key) => !['name', 'content', 'sourcePath', 'expectedSha256', 'fromPath'].includes(key))) throw new Error('Unsupported file-copy argument.')
        if (args['fromPath'] !== undefined) {
          if (args['content'] !== undefined || args['sourcePath'] !== undefined || args['expectedSha256'] !== undefined) throw new Error('Hand in a built file with name and fromPath only.')
          const name = nameOf(args['name'], true)
          const { data, sheets } = await handIn(args['fromPath'], name, context.signal)
          context.signal?.throwIfAborted()
          options.assertActive?.()
          const result = await save(name, data, context.signal)
          return JSON.stringify({ ...result, completeReadback: true, ...(sheets ? { sheets } : {}),
            verified: 'saved bytes match the file built in the task folder; task meaning, formulas and application rendering are not verified',
            ...(TEXT.has(extname(name).toLowerCase()) ? inspect(data, result.path) : { bytes: data.length }) })
        }
        const name = nameOf(args['name'])
        if (typeof args['content'] !== 'string' || Buffer.byteLength(args['content']) > CONTENT_BYTES) throw new Error('Supply complete UTF-8 content up to 8 MB.')
        const data = Buffer.from(args['content'])
        textOf(data, name)
        if (args['sourcePath'] !== undefined || args['expectedSha256'] !== undefined) {
          if (typeof args['sourcePath'] !== 'string' || typeof args['expectedSha256'] !== 'string') throw new Error('A revision needs both sourcePath and expectedSha256.')
          await readSource(args['sourcePath'], context.signal, args['expectedSha256'])
        }
        context.signal?.throwIfAborted()
        options.assertActive?.()
        const result = await save(name, data, context.signal)
        return JSON.stringify({ ...result,
          verified: 'saved bytes match the requested content; task meaning, formulas and application rendering are not verified',
          ...inspect(data, result.path) })
      },
    },
    ...documentTools(readSource, save, locate),
    ...(options.findFiles ? [{
      name: 'find_files', effect: 'read' as const, acts: false,
      description: 'Find the person\'s saved files by words in their names, in folders they made available. Returns paths and names only, no content.',
      argsSchema: schema({ query: { type: 'string', minLength: 1, maxLength: 120 } }, ['query']),
      async run(args: Record<string, unknown>, context: AgentToolContext): Promise<string> {
        if (Object.keys(args).some((k) => k !== 'query')) throw new Error('Unsupported find-files argument.')
        const query = args['query']
        if (typeof query !== 'string' || !query.trim() || query.length > 120 || query.includes('\0')) throw new Error('Supply words from the file name, up to 120 characters.')
        options.assertActive?.()
        context.signal?.throwIfAborted()
        const found = await options.findFiles!(query.trim(), context.signal)
        context.signal?.throwIfAborted()
        options.assertActive?.()
        const matches = found.matches.slice(0, 20)
        context.onSources?.(matches.map((f) => f.name))
        return JSON.stringify({
          query: query.trim(),
          matches: matches.map((f) => ({ path: f.path, name: f.name, folder: f.folder, ...(f.modified ? { modified: f.modified } : {}) })),
          limited: found.limited || found.matches.length > 20,
          note: 'This is a bounded filename search, not proof that a file does not exist. Private and hidden folders are excluded. Request an exact path if needed.',
        })
      },
    }] : []),
  ]
}

export function artifactId(value: unknown): string {
  const id = typeof value === 'string' && value.startsWith('engram-artifact:') ? decodeURIComponent(value.slice('engram-artifact:'.length)) : value
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i.test(id)) throw new Error('Invalid artifact. Use the returned artifact id or engram-artifact link, not a filesystem path.')
  nameOf(id.slice(37), true, true)
  return id
}

const UNREADABLE = 'Supply an absolute path to a supported saved file.'
const ARTIFACT_PREFIX = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i
export const displayName = (id: string): string => id.replace(ARTIFACT_PREFIX, '')
export const fileNames = (path: string): string[] => [path, displayName(path.split(/[\\/]/).at(-1)!)]

export async function resolveArtifact(directory: string, value: unknown): Promise<string> {
  const id = artifactId(value)
  const root = await realpath(directory)
  const path = await realpath(join(root, id))
  if (relative(root, path) !== id || !(await stat(path)).isFile()) throw new Error('Artifact is outside this chat.')
  return path
}
