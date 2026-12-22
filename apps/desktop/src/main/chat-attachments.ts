import { clipboard, ipcMain, nativeImage } from 'electron'
import { fitImage } from './image-fit.js'
import { randomUUID } from 'node:crypto'
import { mkdir, open, realpath } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import { extractDocumentText, validateTextTable, type AgentTool, type AgentToolContext, type Picture, type VaultPaths } from 'core'
import { attachmentError, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT } from '../shared/attachments.js'
import type { ChatAttachmentDto, ChatAttachmentPreviewDto, ChatTurnDto } from '../shared/types.js'
import { desktopOwner } from './desktop-access.js'
import { isRoomWindow } from './room-window.js'
import { qrText, type ImagePort } from './friends.js'
import { avatarPicture } from './avatar-image.js'

const directory = (paths: VaultPaths) => join(paths.cache, 'chat-attachments')
const images: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
const videos: Record<string, string> = { '.mp4': 'video/mp4', '.webm': 'video/webm' }
const textExtensions = ['.txt', '.md', '.csv', '.tsv', '.json', '.log']

export async function readAttachment(paths: VaultPaths, id: unknown, signal?: AbortSignal) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i.test(id) || attachmentError(id.slice(37), 1)) throw new Error('Invalid chat attachment.')
  const root = await realpath(directory(paths))
  const path = await realpath(join(root, id))
  if (relative(root, path) !== id) throw new Error('Attachment is outside this chat cache.')
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > ATTACHMENT_MAX_BYTES) throw new Error('Attachment is too large or unavailable.')
    const buffer = Buffer.alloc(info.size + 1)
    let length = 0
    while (length < buffer.length) {
      signal?.throwIfAborted()
      const next = await handle.read(buffer, length, buffer.length - length, length)
      if (!next.bytesRead) break
      length += next.bytesRead
    }
    if (length !== info.size) throw new Error('Attachment changed while being read.')
    return { path, bytes: buffer.subarray(0, length), name: id.slice(37), id }
  } finally { await handle.close() }
}

export async function previewChatAttachment(paths: VaultPaths, id: unknown): Promise<ChatAttachmentPreviewDto> {
  const file = await readAttachment(paths, id)
  const ext = extname(file.name).toLowerCase()
  const mime = images[ext] ?? videos[ext]
  const meta = { id: file.id, name: file.name, size: file.bytes.length }
  if (mime) return { ...meta, mime, data: file.bytes }
  if (textExtensions.includes(ext)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)
    if (text.includes('\0')) return { ...meta, text: 'Unsupported text: this file contains NUL bytes. No text preview is available.', truncated: false }
    return { ...meta, text: text.slice(0, 60_000), truncated: text.length > 60_000 }
  }
  return meta
}

export function chatAttachmentIds(current: unknown, history: ChatTurnDto[]): string[] {
  if (current !== undefined && (!Array.isArray(current) || current.length > ATTACHMENT_MAX_COUNT || current.some(id => typeof id !== 'string') || new Set(current).size !== current.length)) throw new Error(`Attach up to ${ATTACHMENT_MAX_COUNT} files per message.`)
  const ids = new Set<string>((current ?? []) as string[])
  for (const turn of history.slice().reverse()) {
    if (ids.size >= ATTACHMENT_MAX_COUNT) break
    if (turn.role !== 'user' || !Array.isArray(turn.attachments)) continue
    for (const id of turn.attachments.slice(-ATTACHMENT_MAX_COUNT).reverse()) {
      if (ids.size >= ATTACHMENT_MAX_COUNT) break
      if (typeof id === 'string') ids.add(id)
    }
  }
  return [...ids]
}

export async function saveChatAttachment(paths: VaultPaths, name: string, data: Uint8Array): Promise<ChatAttachmentDto> {
  if (!(data instanceof Uint8Array)) throw new Error('Attachment bytes are invalid.')
  const error = attachmentError(name, data.byteLength)
  if (error) throw new Error(error)
  if (images[extname(name).toLowerCase()] && nativeImage.createFromBuffer(Buffer.from(data)).isEmpty()) throw new Error('This image could not be read.')
  await mkdir(directory(paths), { recursive: true })
  const root = await realpath(directory(paths))
  const id = `${randomUUID()}-${name}`
  const handle = await open(join(root, id), 'wx')
  try { await handle.writeFile(data) } finally { await handle.close() }
  return { id, name, size: data.byteLength }
}

export const appImage: ImagePort = {
  png: ({ width, height, data }) => nativeImage.createFromBitmap(Buffer.from(data), { width, height }).toPNG(),
  pixels: bytes => { const image = nativeImage.createFromBuffer(bytes); return image.isEmpty() ? undefined : { ...image.getSize(), data: image.toBitmap() } },
}

const attachedPicture = (paths: VaultPaths, ids: readonly string[]): Picture => async image => {
  const id = ids.find(one => one === image || one.slice(37) === image)
  return id ? avatarPicture((await readAttachment(paths, id)).bytes) : { refused: 'No file by that name is attached in this chat.' }
}

const NO_TEXT = 'no readable text was extracted. Say so if the task needs its contents; do not invent them.'
export async function readChatAttachments(paths: VaultPaths, ids: unknown, signal?: AbortSignal) {
  if (ids === undefined || Array.isArray(ids) && ids.length === 0) return { context: '', paths: [] as string[], evidencePaths: [] as string[], tools: [] as AgentTool[], codes: [] as string[], picture: attachedPicture(paths, []) }
  if (!Array.isArray(ids) || ids.length > ATTACHMENT_MAX_COUNT || new Set(ids).size !== ids.length) throw new Error(`Attach up to ${ATTACHMENT_MAX_COUNT} files per message.`)
  const parts: string[] = []
  const files: string[] = []
  const evidencePaths: string[] = [], codes: string[] = []
  const pictures = new Map<string, { name: string; data: string; mimeType: string }>()
  let remaining = 120_000, remainingBytes = 120_000
  for (const id of ids) {
    signal?.throwIfAborted()
    const { path, bytes } = await readAttachment(paths, id, signal)
    files.push(path)
    const name = id.slice(37)
    const ext = extname(name).toLowerCase()
    const mimeType = images[ext]
    if (mimeType) {
      pictures.set(id, { name, data: bytes.toString('base64'), mimeType })
      const code = qrText(bytes, appImage)
      if (code) codes.push(code)
      parts.push(`Image ${JSON.stringify(name)}: it can be read as an attachment by the id ${JSON.stringify(id)}.${code ? ` It holds a QR code that reads: ${code}` : ''}`)
      continue
    }
    if (videos[ext]) {
      parts.push(`Video ${JSON.stringify(name)}: the chat can play this file, but no frames or audio were given to you. Do not claim to have watched it.`)
      continue
    }
    const limits: string[] = []
    const text = textExtensions.includes(ext)
      ? new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      : await extractDocumentText(path, { minLength: 1, bytes, signal, onLimit: message => limits.push(message) })
    if (text?.includes('\0')) {
      parts.push(`Attachment ${JSON.stringify(name)}: ${NO_TEXT}`)
      continue
    }
    const tableValidation = typeof text === 'string' ? validateTextTable(text, name) : undefined
    const sliced = text?.slice(0, Math.min(remaining, 60_000))
    const content = sliced === undefined ? undefined : Buffer.from(sliced).subarray(0, remainingBytes).toString().replace(/\uFFFD+$/, '')
    const cap = content?.length ?? 0
    remaining -= cap
    remainingBytes -= Buffer.byteLength(content ?? '')
    if (text && text.length > cap) limits.push(`text is limited to ${cap.toLocaleString('en-US')} characters here and 120,000 per turn.`)
    if (content && limits.length === 0 && tableValidation?.valid !== false) evidencePaths.push(path)
    const tableNote = tableValidation ? `\n[Table check: ${JSON.stringify(tableValidation)}. Rows include the header.]` : ''
    parts.push(text ? `Attachment ${JSON.stringify(name)}:\n${content ?? ''}${tableNote}${limits.length ? `\n[Partial: ${limits.join(' ')}]` : ''}` : `Attachment ${JSON.stringify(name)}: ${NO_TEXT}`)
  }
  signal?.throwIfAborted()
  const read = async (args: Record<string, unknown>, context: AgentToolContext) => {
    if (Object.keys(args).some(key => key !== 'id') || typeof args['id'] !== 'string' || !pictures.has(args['id'])) throw new Error('Choose an image attached to this message.')
    const { name, data, mimeType } = pictures.get(args['id'])!
    context.onSources?.([name])
    return { text: `Attached image ${JSON.stringify(name)}.`, image: fitImage({ data, mimeType }) }
  }
  const tools: AgentTool[] = pictures.size ? [{ name: 'read_attachment', effect: 'read', acts: false, description: 'View an image explicitly attached to this message. Use the attachment id from the message.', argsSchema: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' } }, required: ['id'] }, run: async (args, context) => (await read(args, context)).text, runRich: read }] : []
  return { context: parts.join('\n\n'), paths: files, evidencePaths, tools, codes, picture: attachedPicture(paths, ids) }
}

export async function chatAttachmentText(paths: VaultPaths, id: string, signal: AbortSignal): Promise<string> {
  const name = id.slice(37)
  return images[extname(name).toLowerCase()] ? `Image ${JSON.stringify(name)}.` : (await readChatAttachments(paths, [id], signal)).context
}

export function registerChatAttachmentIpc(paths: VaultPaths): void {
  const handle = (name: string, action: (...args: unknown[]) => unknown) => {
    ipcMain.removeHandler(name)
    ipcMain.handle(name, (event, ...args: unknown[]) => {
      if ((event.sender !== desktopOwner()?.webContents && !isRoomWindow(event.sender)) || event.senderFrame !== event.sender.mainFrame) throw new Error('Chat actions are only available from the main window.')
      return action(...args)
    })
  }
  handle('chat:attach', (name, data) => {
    if (typeof name !== 'string' || !(data instanceof Uint8Array)) throw new Error('Attachment bytes are invalid.')
    return saveChatAttachment(paths, name, data)
  })
  handle('chat:attachmentPreview', id => previewChatAttachment(paths, id))
  handle('chat:attachmentCopy', async id => {
    const file = await readAttachment(paths, id)
    if (!textExtensions.includes(extname(file.name).toLowerCase())) throw new Error('Only text attachments can be copied.')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)
    if (text.length > 2_000_000 || text.includes('\0')) throw new Error('This attachment cannot be copied as plain text.')
    clipboard.writeText(text)
  })
  handle('clipboard:writeText', (text, html) => {
    if (typeof text !== 'string' || text.length > 2_000_000) throw new Error('Text is too large to copy.')
    if (html === undefined) { clipboard.writeText(text); return }
    if (typeof html !== 'string' || html.length > 2_000_000) throw new Error('Text is too large to copy.')
    clipboard.write({ text, html })
  })
}
