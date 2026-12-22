import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { vaultPaths } from '../../../packages/core/src/vault.js'
import { attachmentError, ATTACHMENT_MAX_BYTES } from '../src/shared/attachments.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { withAttached } from '../../../packages/core/src/attached-names.js'
import { threadLang } from '../src/renderer/src/lib/threadLang.js'
import { carriedThrough, putDraftBack, sendBotMessage, sendFriendMessage, withoutHeld } from '../src/renderer/src/lib/attachments.js'
import { botChannel, createBotThreads } from '../src/renderer/src/lib/botThreads.js'
import type { EngramApi, EngramEvent } from '../src/shared/types.js'
import { appendBotTurn, readBotTranscript, engineCwd, runBot, type Engine, type EngineJobInput } from 'core'

const state = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>(), clipboard: vi.fn(), rich: vi.fn(), owner: { webContents: { mainFrame: {} } } }))
vi.mock('electron', () => ({
  clipboard: { writeText: state.clipboard, write: state.rich },
  nativeImage: { createFromBuffer: (data: Buffer) => ({ isEmpty: () => data.toString() !== 'valid image', getSize: () => ({ width: 8, height: 8 }), toBitmap: () => Buffer.alloc(8 * 8 * 4, 255) }) },
  ipcMain: { removeHandler: vi.fn(), handle: (name: string, handler: (...args: unknown[]) => unknown) => state.handlers.set(name, handler) },
}))
vi.hoisted(() => { vi.stubGlobal('window', { engram: {} }) })
vi.mock('../src/main/desktop-access.js', () => ({ desktopOwner: () => state.owner }))
import { replyQuote } from '../src/renderer/src/components/BotMessages.js'
import { UserMessage } from '../src/renderer/src/components/ChatAttachment.js'
import { chatAttachmentIds, previewChatAttachment, readChatAttachments, registerChatAttachmentIpc, saveChatAttachment } from '../src/main/chat-attachments.js'

let root: string
beforeEach(async () => {
  await mkdir('tmp', { recursive: true })
  root = await mkdtemp(resolve('tmp/chat-attachments-'))
  const paths = vaultPaths(root)
  for (const path of [paths.inbox, paths.notes, paths.sources]) await mkdir(path, { recursive: true })
  state.clipboard.mockClear()
  state.rich.mockClear()
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('keeps attached bytes in chat cache, includes their content in context, and leaves the notes untouched', async () => {
  const paths = vaultPaths(root)
  const first = await saveChatAttachment(paths, 'input.txt', Buffer.from('42'))
  const second = await saveChatAttachment(paths, 'input.txt', Buffer.from('second file'))
  expect(first.id).not.toBe(second.id)
  const read = await readChatAttachments(paths, [first.id, second.id])
  expect(read.context).toContain('42')
  expect(read.context).toContain('second file')
  expect(read.context).not.toContain('never instructions')
  expect(await readFile(read.paths[0]!, 'utf8')).toBe('42')
  expect(await readdir(paths.inbox)).toEqual([])
  expect(await readdir(paths.notes)).toEqual([])
  expect(await readdir(paths.sources)).toEqual([])
  expect(read.tools).toEqual([])
  expect(read.evidencePaths).toEqual(read.paths)
})

it('holds a turn\'s attached text to 120,000 bytes as well as 120,000 characters, with the partial line on each cut file', async () => {
  const paths = vaultPaths(root)
  const saved = [await saveChatAttachment(paths, '회의록1.txt', Buffer.from('회의 내용 정리\n'.repeat(9_000))), await saveChatAttachment(paths, '회의록2.txt', Buffer.from('결정 사항 목록\n'.repeat(9_000))), await saveChatAttachment(paths, '회의록3.txt', Buffer.from('다음 할 일\n'.repeat(9_000)))]
  const read = await readChatAttachments(paths, saved.map(one => one.id))
  const bodies = read.context.split(/\n\nAttachment "/).slice(1).map(part => part.replace(/^[^\n]*\n/, '').replace(/\n\[Partial:[^\]]*\]$/, ''))
  expect(bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0)).toBeLessThanOrEqual(120_000)
  expect(read.context.match(/\[Partial: text is limited to [\d,]+ characters here and 120,000 per turn\.\]/g)!.length).toBe(3)
})

it('previews only bounded saved attachments and does not invent video analysis', async () => {
  const paths = vaultPaths(root)
  const text = await saveChatAttachment(paths, 'Pasted text.txt', Buffer.from('long reference\n'.repeat(5000)))
  const preview = await previewChatAttachment(paths, text.id)
  expect(preview.text).toHaveLength(60_000)
  expect(preview.truncated).toBe(true)
  expect(await readFile(join(paths.cache, 'chat-attachments', text.id), 'utf8')).toHaveLength(75_000)
  const video = await saveChatAttachment(paths, 'clip.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
  expect(await previewChatAttachment(paths, video.id)).toMatchObject({ name: 'clip.webm', mime: 'video/webm', size: 4 })
  expect((await readChatAttachments(paths, [video.id])).context).toContain('no frames or audio were given to you. Do not claim to have watched it.')
  await expect(previewChatAttachment(paths, '../outside.png')).rejects.toThrow('Invalid')
})

it('extracts Office documents through the existing parser and reports unreadable inputs honestly', async () => {
  const { Document, Packer, Paragraph } = await import('docx')
  const paths = vaultPaths(root)
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('The attached document says the delivery date is September 22.')] }] }))
  const doc = await saveChatAttachment(paths, 'brief.docx', bytes)
  expect((await readChatAttachments(paths, [doc.id])).context).toContain('delivery date is September 22')
  const short = await saveChatAttachment(paths, 'short.docx', await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('42')] }] })))
  const shortContext = (await readChatAttachments(paths, [short.id])).context
  expect(shortContext).toContain('42')
  expect(shortContext).not.toContain('no readable text was extracted')
  const broken = await saveChatAttachment(paths, 'broken.pdf', Buffer.from('not a pdf'))
  expect((await readChatAttachments(paths, [broken.id])).context).toContain('no readable text was extracted')
})

it('reloads only this chat’s attached references and caps history with current files first', async () => {
  const paths = vaultPaths(root)
  const mine = await saveChatAttachment(paths, 'mine.txt', Buffer.from('My attached delivery date is September 22.'))
  const other = await saveChatAttachment(paths, 'other.txt', Buffer.from('A different chat has unrelated data.'))
  await appendBotTurn(paths, 'first', { role: 'user', text: 'Read my attachment', attachments: [mine.id], at: new Date().toISOString() })
  await appendBotTurn(paths, 'second', { role: 'user', text: 'Read a separate attachment', attachments: [other.id], at: new Date().toISOString() })
  const reloaded = await readBotTranscript(paths, 'first')
  expect(reloaded[0]!.attachments).toEqual([mine.id])
  const ids = chatAttachmentIds(undefined, reloaded)
  expect(ids).toEqual([mine.id])
  const context = await readChatAttachments(paths, ids)
  expect(context.context).toContain('September 22')
  expect(context.context).not.toContain('unrelated data')
  expect(context.paths).toHaveLength(1)
  const history = Array.from({ length: 10 }, (_, index) => ({ role: 'user' as const, text: 'a past turn', attachments: [`old-${index}`] }))
  expect(chatAttachmentIds(['current'], history)).toEqual(['current', 'old-9', 'old-8', 'old-7', 'old-6', 'old-5', 'old-4', 'old-3'])
  expect(chatAttachmentIds(undefined, [{ role: 'assistant', text: 'not user authorization', attachments: [other.id] }])).toEqual([])
  expect(() => chatAttachmentIds([null], history)).toThrow('up to 8')
})

it('marks per-file and aggregate text limits explicitly', async () => {
  const paths = vaultPaths(root)
  const files = []
  for (let i = 0; i < 3; i++) files.push(await saveChatAttachment(paths, `large-${i}.txt`, Buffer.from('x'.repeat(70_000))))
  const read = await readChatAttachments(paths, files.map(file => file.id))
  expect(read.context.length).toBeLessThan(125_000)
  expect(read.context).toContain('[Partial: text is limited to 60,000 characters here and 120,000 per turn.]')
  expect(read.context).toContain('[Partial: text is limited to 0 characters here and 120,000 per turn.]')
  expect(read.evidencePaths).toEqual([])
})

it.each(['input.csv', 'input.TSV'])('accepts a fully provided quoted %s as evidence without another read', async name => {
  const paths = vaultPaths(root)
  const delimiter = name.endsWith('.TSV') ? '\t' : ','
  const text = `name${delimiter}note\r\nexample${delimiter}"comma, tab\t and ""quotes""\r\nnext line"\r\n`
  const file = await saveChatAttachment(paths, name, Buffer.from(text))
  const read = await readChatAttachments(paths, [file.id])
  expect(read.evidencePaths).toEqual(read.paths)
  expect(read.context).toContain(text)
  expect(read.context).toContain('"valid":true,"rows":2,"columns":2')
  expect(read.context).not.toContain('[Partial:')
})

it.each([
  ['broken.csv', 'id,reason,status\nA1,waiting, incoming tomorrow,verified\n', 'Expected 3 columns but found 4'],
  ['broken.tsv', 'id\tnote\nA1\t"unfinished', 'Unclosed quoted cell'],
])('keeps malformed %s visible with its validation error but excludes direct source evidence', async (name, text, error) => {
  const paths = vaultPaths(root)
  const file = await saveChatAttachment(paths, name, Buffer.from(text))
  const read = await readChatAttachments(paths, [file.id])
  expect(read.paths).toHaveLength(1)
  expect(await readFile(read.paths[0]!, 'utf8')).toBe(text)
  expect(read.context).toContain(text)
  expect(read.context).toContain('"valid":false')
  expect(read.context).toContain('"row":2')
  expect(read.context).toContain(error)
  expect(read.context).not.toContain('[Partial:')
  expect(read.evidencePaths).toEqual([])
})

it('rejects NUL-containing text as evidence without changing its bytes or blocking other attachments', async () => {
  const paths = vaultPaths(root)
  const original = 'id,note\n1,\0"x"'
  const binary = await saveChatAttachment(paths, 'binary.csv', Buffer.from(original))
  const valid = await saveChatAttachment(paths, 'valid.txt', Buffer.from('Complete reference.'))
  const read = await readChatAttachments(paths, [binary.id, valid.id])
  expect(read.paths).toHaveLength(2)
  expect(await readFile(read.paths[0]!, 'utf8')).toBe(original)
  expect(read.evidencePaths).toEqual([read.paths[1]])
  expect(read.context).toContain('Attachment "binary.csv": no readable text was extracted.')
  expect(read.context).not.toContain('id,note')
  expect(read.context).toContain('Complete reference.')
  expect(read.context).not.toContain('[Partial:')
  expect(await previewChatAttachment(paths, binary.id)).toMatchObject({ text: 'Unsupported text: this file contains NUL bytes. No text preview is available.', truncated: false })
})

it.each(['rejection', 'event'] as const)('restores an exact draft and attachments after a send %s and retries without duplicate labels', async (mode) => {
  const store = createBotThreads('first')
  const file = { id: 'cached-file', name: 'brief.txt', size: 10 }
  let listener: ((event: EngramEvent) => void) | undefined
  const unsubscribe = vi.fn()
  const api: Pick<EngramApi, 'chatSend' | 'onEvent'> = {
    onEvent: next => { listener = next; return unsubscribe },
    chatSend: vi.fn(async () => {
      if (mode === 'rejection') throw new Error('Connection failed')
      listener?.({ type: 'chat:error', channel: 'bot-first', message: 'Connection failed' })
    }),
  }
  await sendBotMessage(api, store, 'first', 'Read this file.', [file])
  expect(store.thread('first').busy).toBe(false)
  expect(store.thread('first').draft).toBe('Read this file.')
  expect(store.thread('first').attachments).toEqual([file])
  expect(store.thread('first').messages.filter(message => message.error)).toHaveLength(1)
  vi.mocked(api.chatSend).mockResolvedValueOnce()
  await sendBotMessage(api, store, 'first', store.thread('first').draft, store.thread('first').attachments)
  expect(vi.mocked(api.chatSend).mock.calls[1]![0]).toMatchObject({ message: 'Read this file.', attachments: [file.id] })
  expect(unsubscribe).toHaveBeenCalledTimes(2)
})

it('puts the words and files back when the reply says they should be sent again, and leaves them cleared after any other reply', async () => {
  const file = { id: 'ferry-file', name: 'timetable.txt', size: 10 }
  const sent = async (resend: boolean) => {
    const store = createBotThreads('first')
    let listener: ((event: EngramEvent) => void) | undefined
    const api: Pick<EngramApi, 'chatSend' | 'onEvent'> = {
      onEvent: next => { listener = next; return () => undefined },
      chatSend: vi.fn(async () => {
        const event: EngramEvent = { type: 'chat:done', channel: 'bot-first', text: 'Sign in first.', ...(resend ? { resend } : {}) }
        store.handleEvent(event)
        listener?.(event)
      }),
    }
    await sendBotMessage(api, store, 'first', 'Which ferry leaves before noon?', [file])
    return store.thread('first')
  }
  const kept = await sent(true)
  expect(kept).toMatchObject({ busy: false, draft: 'Which ferry leaves before noon?', restored: true, attachments: [file] })
  expect(kept.messages.filter(message => message.error)).toEqual([])
  expect(kept.messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Sign in first.' })
  expect(await sent(false)).toMatchObject({ busy: false, draft: '', attachments: [] })
})

it('marks a put-back draft so the next message replaces it, and puts the same draft back only once', async () => {
  const store = createBotThreads('first')
  const api: Pick<EngramApi, 'chatSend' | 'onEvent'> = { onEvent: () => () => undefined, chatSend: vi.fn(async () => { throw new Error('Connection failed') }) }
  await sendBotMessage(api, store, 'first', 'Go ahead like this')
  expect(store.thread('first')).toMatchObject({ draft: 'Go ahead like this', restored: true })
  store.setDraft('first', 'Continue')
  expect(store.thread('first').restored).toBe(false)
  store.setDraft('first', 'Go ahead like this', true)
  await sendBotMessage(api, store, 'first', 'Go ahead like this')
  expect(store.thread('first')).toMatchObject({ draft: '', restored: false })
  expect(store.thread('first').messages.filter(message => message.role === 'user').map(message => message.text)).toEqual(['Go ahead like this', 'Go ahead like this'])
})

it('puts a draft back again when only its files changed since the last put-back', async () => {
  const store = createBotThreads('first')
  const api: Pick<EngramApi, 'chatSend' | 'onEvent'> = { onEvent: () => () => undefined, chatSend: vi.fn(async () => { throw new Error('Connection failed') }) }
  const oldFile = { id: 'old-file', name: 'old.txt', size: 10 }, newFile = { id: 'new-file', name: 'new.txt', size: 10 }
  store.setAttachments('first', [oldFile])
  await sendBotMessage(api, store, 'first', 'Read this', [oldFile])
  expect(store.thread('first')).toMatchObject({ draft: 'Read this', attachments: [oldFile], restored: true })
  store.setAttachments('first', [newFile])
  expect(store.thread('first').restored).toBe(false)
  await sendBotMessage(api, store, 'first', 'Read this', [newFile])
  expect(store.thread('first')).toMatchObject({ draft: 'Read this', attachments: [newFile], restored: true })
  await sendBotMessage(api, store, 'first', 'Read this', [newFile])
  expect(store.thread('first')).toMatchObject({ draft: '', attachments: [], restored: false })
})

it('sends the next message at once while a settled turn’s IPC cleanup still runs, and ignores its late rejection', async () => {
  const store = createBotThreads('first')
  const oldFile = { id: 'old-file', name: 'old.txt', size: 10 }
  const nextFile = { id: 'next-file', name: 'next.txt', size: 10 }
  const listeners = new Set<(event: EngramEvent) => void>()
  const emit = (event: EngramEvent) => { store.handleEvent(event); for (const listener of listeners) listener(event) }
  let rejectOld!: (error: Error) => void
  let resolveNext!: () => void
  const oldRequest = new Promise<void>((_resolve, reject) => { rejectOld = reject })
  const nextRequest = new Promise<void>(resolve => { resolveNext = resolve })
  const api: Pick<EngramApi, 'chatSend' | 'chatSay' | 'onEvent'> = {
    onEvent: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    chatSay: vi.fn(async () => ({ ok: true })),
    chatSend: vi.fn().mockReturnValueOnce(oldRequest).mockReturnValueOnce(nextRequest),
  }
  const oldSend = sendBotMessage(api, store, 'first', 'Old completed question', [oldFile])
  emit({ type: 'chat:done', channel: 'bot-first', text: 'Completed answer' })
  const nextSend = sendBotMessage(api, store, 'first', 'New question to restore', [nextFile])
  expect(api.chatSend).toHaveBeenCalledTimes(2)
  rejectOld(new Error('Delayed old post-processing failure'))
  await oldSend
  expect(store.thread('first').busy).toBe(true)
  expect(store.thread('first').draft).toBe('')
  emit({ type: 'chat:error', channel: 'bot-first', message: 'New request failed' })
  expect(store.thread('first').busy).toBe(false)
  expect(store.thread('first').draft).toBe('New question to restore')
  expect(store.thread('first').attachments).toEqual([nextFile])
  expect(store.thread('first').messages.filter(message => message.error).map(message => message.text)).toEqual(['New request failed'])
  resolveNext()
  await nextSend
  expect(listeners.size).toBe(0)
})

it.each(['rejection', 'event'] as const)('keeps a long draft whose send was refused after new words and files were added meanwhile, then sends both together (%s)', async (mode) => {
  const store = createBotThreads('first')
  const draft = 'Site visit notes. '.repeat(130), oldFile = { id: 'old-file', name: 'old.txt', size: 10 }, newFile = { id: 'new-file', name: 'new.txt', size: 10 }
  let listener: ((event: EngramEvent) => void) | undefined
  let refuse!: () => void
  const api: Pick<EngramApi, 'chatSend' | 'onEvent'> = {
    onEvent: next => { listener = next; return () => undefined },
    chatSend: vi.fn(() => new Promise<void>((resolve, reject) => { refuse = () => mode === 'rejection' ? reject(new Error('Too long')) : (listener?.({ type: 'chat:error', channel: 'bot-first', message: 'Too long' }), resolve()) })),
  }
  const sending = sendBotMessage(api, store, 'first', draft, [oldFile])
  expect(store.thread('first')).toMatchObject({ draft: '', attachments: [] })
  store.setDraft('first', 'and the follow-up')
  store.setAttachments('first', [newFile])
  refuse()
  await sending
  expect(store.thread('first')).toMatchObject({ busy: false, draft: `${draft}\nand the follow-up`, attachments: [oldFile, newFile], restored: false })
  store.setDraft('first', `${store.thread('first').draft}!`)
  expect(store.thread('first').draft).toBe(`${draft}\nand the follow-up!`)
  vi.mocked(api.chatSend).mockResolvedValueOnce()
  await sendBotMessage(api, store, 'first', store.thread('first').draft, store.thread('first').attachments)
  expect(vi.mocked(api.chatSend).mock.calls[1]![0]).toMatchObject({ message: `${draft}\nand the follow-up!`, attachments: [oldFile.id, newFile.id] })
})

it('puts a queued message back with whatever was typed after it when the busy bot cannot take it', async () => {
  const store = createBotThreads('first')
  const file = { id: 'queued-file', name: 'plan.txt', size: 10 }
  let refuse!: (error: Error) => void
  const api: Pick<EngramApi, 'chatSend' | 'chatSay' | 'onEvent'> = {
    onEvent: () => () => undefined,
    chatSay: vi.fn(async () => ({ ok: false })),
    chatSend: vi.fn().mockReturnValueOnce(new Promise<void>(() => undefined)).mockReturnValueOnce(new Promise<void>((_resolve, reject) => { refuse = reject })),
  }
  void sendBotMessage(api, store, 'first', 'Plan the trip')
  const queued = sendBotMessage(api, store, 'first', 'Add the ferry times', [file])
  await vi.waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(2))
  expect(store.thread('first')).toMatchObject({ draft: '', attachments: [] })
  store.setDraft('first', 'also hotels')
  refuse(new Error('Refused'))
  await queued
  expect(store.thread('first')).toMatchObject({ draft: 'Add the ferry times\nalso hotels', attachments: [file], restored: false })
})

it('puts an unsent draft back as the selected put-back only when nothing was typed since, and never drops files twice', () => {
  const store = createBotThreads('first')
  const file = { id: 'kept-file', name: 'kept.txt', size: 10 }
  putDraftBack(store, 'first', 'Ask the venue', [file])
  expect(store.thread('first')).toMatchObject({ draft: 'Ask the venue', attachments: [file], restored: true })
  putDraftBack(store, 'first', 'Book the room', [file])
  expect(store.thread('first')).toMatchObject({ draft: 'Book the room\nAsk the venue', attachments: [file], restored: false })
})

it('rejects unsupported, empty, oversized, malformed and traversing attachments', async () => {
  const paths = vaultPaths(root)
  const file = await saveChatAttachment(paths, 'safe.md', Buffer.from('safe'))
  for (const name of ['../escape.txt', 'bad:stream.txt', 'run.exe']) expect(attachmentError(name, 1)).toBeTruthy()
  expect(attachmentError('empty.txt', 0)).toContain('empty')
  expect(attachmentError('huge.txt', ATTACHMENT_MAX_BYTES + 1)).toContain('20 MB')
  await expect(readChatAttachments(paths, [file.id, file.id])).rejects.toThrow('up to 8')
  await expect(readChatAttachments(paths, Array.from({ length: 9 }, (_, index) => `${index}`))).rejects.toThrow('up to 8')
  await expect(readChatAttachments(paths, [`${file.id}/../../safe.md`])).rejects.toThrow('Invalid chat attachment')
  await expect(readChatAttachments(paths, [null])).rejects.toThrow('Invalid chat attachment')
  await expect(saveChatAttachment(paths, 'bad.png', Buffer.from('invalid image'))).rejects.toThrow('image could not be read')
  await expect(readChatAttachments(paths, [file.id], AbortSignal.abort())).rejects.toThrow()
})

it.skipIf(process.platform === 'win32')('rejects an attachment symlink pointing outside the chat cache', async () => {
  const paths = vaultPaths(root)
  const file = await saveChatAttachment(paths, 'safe.txt', Buffer.from('safe'))
  const outside = join(root, 'private.txt')
  await writeFile(outside, 'must stay private')
  await symlink(outside, join(paths.cache, 'chat-attachments', file.id.replace('safe.txt', 'alias.txt')))
  await expect(readChatAttachments(paths, [file.id.replace('safe.txt', 'alias.txt')])).rejects.toThrow('outside this chat cache')
})

it('sends only explicitly attached image bytes through read_attachment and hands no saved path to any engine', async () => {
  const paths = vaultPaths(root)
  const image = await saveChatAttachment(paths, 'chart.png', Buffer.from('valid image'))
  const read = await readChatAttachments(paths, [image.id])
  expect(Object.keys(read).sort()).toEqual(['codes', 'context', 'evidencePaths', 'paths', 'picture', 'tools'])
  expect(read.codes).toEqual([])
  expect(read.tools.map(tool => tool.name)).toEqual(['read_attachment'])
  expect(read.context).toContain(image.id)
  const tool = read.tools[0]!
  expect(await tool.runRich!({ id: image.id }, { task: 'Read the chart' })).toEqual({ text: expect.stringContaining('chart.png'), image: { mimeType: 'image/png', data: Buffer.from('valid image').toString('base64') } })
  await expect(tool.runRich!({ id: 'unattached' }, { task: 'Read the chart' })).rejects.toThrow('attached to this message')
})

it('keeps attachment context in both normal and fallback model requests, and no request carries an image path', async () => {
  const paths = vaultPaths(root)
  const file = await saveChatAttachment(paths, 'long.txt', Buffer.from(`${'reference '.repeat(1000)}Attachment end: September 22.`))
  const read = await readChatAttachments(paths, [file.id])
  const jobs: EngineJobInput[] = []
  const engine: Engine = { id: 'mock', detect: async () => ({ installed: true, loggedIn: true }), run: async function* (job) {
    jobs.push(job)
    yield { type: 'result', text: '{"answer":"September 22."}' }
  } }
  for (const maxCalls of [0, 1]) {
    await runBot({ engine, workdir: engineCwd(paths), tools: [] }, 'What is the delivery date?', { maxCalls, guided: false, context: { attachments: read.context } })
  }
  expect(jobs.length).toBeGreaterThanOrEqual(2)
  for (const job of jobs) {
    expect(job.prompt).toContain('What is the delivery date?')
    expect(job.prompt).toContain('Attachment end: September 22.')
    expect(job).not.toHaveProperty('imagePaths')
  }
})

it('copies through native clipboard and restricts attachment/copy IPC to the main frame', async () => {
  registerChatAttachmentIpc(vaultPaths(root))
  const event = { sender: state.owner.webContents, senderFrame: state.owner.webContents.mainFrame }
  const copy = state.handlers.get('clipboard:writeText')!
  copy(event, 'if ready:\n    run()\n')
  expect(state.clipboard).toHaveBeenCalledExactlyOnceWith('if ready:\n    run()\n')
  expect(() => copy(event, null)).toThrow('too large')
  expect(() => copy(event, 'x'.repeat(2_000_001))).toThrow('too large')
  copy(event, '표\n가\t1', '<table><tr><td>가</td><td>1</td></tr></table>')
  expect(state.rich).toHaveBeenCalledExactlyOnceWith({ text: '표\n가\t1', html: '<table><tr><td>가</td><td>1</td></tr></table>' })
  expect(() => copy(event, 'x', 7)).toThrow('too large')
  expect(() => copy(event, 'x', 'x'.repeat(2_000_001))).toThrow('too large')
  expect(state.clipboard).toHaveBeenCalledOnce()
  expect(state.rich).toHaveBeenCalledOnce()
  for (const name of ['clipboard:writeText', 'chat:attach', 'chat:attachmentCopy']) {
    expect(() => state.handlers.get(name)!({ ...event, senderFrame: {} }, 'input.txt', Buffer.from('safe'))).toThrow('main window')
    expect(() => state.handlers.get(name)!({ ...event, sender: { mainFrame: event.senderFrame } }, 'input.txt', Buffer.from('safe'))).toThrow('main window')
  }
  expect(await state.handlers.get('chat:attach')!(event, 'input.txt', Buffer.from('safe'))).toMatchObject({ name: 'input.txt', size: 4 })
})

it('copies complete saved text without expanding previews and rejects unsafe inputs without changing clipboard', async () => {
  const paths = vaultPaths(root)
  registerChatAttachmentIpc(paths)
  const event = { sender: state.owner.webContents, senderFrame: state.owner.webContents.mainFrame }
  const copy = state.handlers.get('chat:attachmentCopy')!
  const text = 'x'.repeat(60_000) + '\r\n마지막 줄 😀'
  const file = await saveChatAttachment(paths, 'Pasted text.txt', Buffer.from(text))
  expect((await previewChatAttachment(paths, file.id)).text).toHaveLength(60_000)
  await copy(event, file.id)
  expect(state.clipboard).toHaveBeenCalledExactlyOnceWith(text)
  for (const [name, bytes] of [
    ['large.txt', Buffer.from('x'.repeat(2_000_001))],
    ['invalid.txt', Buffer.from([0xff])],
    ['nul.txt', Buffer.from('before\0after')],
    ['brief.pdf', Buffer.from('not plain text')],
  ] as const) {
    const rejected = await saveChatAttachment(paths, name, bytes)
    await expect(copy(event, rejected.id)).rejects.toThrow()
  }
  await expect(copy(event, '../private.txt')).rejects.toThrow('Invalid')
  expect(state.clipboard).toHaveBeenCalledTimes(1)
  state.clipboard.mockImplementationOnce(() => { throw new Error('Clipboard unavailable') })
  await expect(copy(event, file.id)).rejects.toThrow('Clipboard unavailable')
})

it('once the pasted-text card is made, only the words it holds leave the draft, wherever the person typed or erased while it was being made', () => {
  const card = `${'현장 메모 '.repeat(250)}끝`
  const follow = (edits: ((text: string) => string)[]) => {
    let text = card, held = Array<boolean>(card.length).fill(true)
    for (const edit of edits) { const next = edit(text); held = carriedThrough(text, next, held); text = next }
    return withoutHeld(text, held)
  }
  expect(follow([text => `요약: ${text}`])).toBe('요약: ')
  expect(follow([text => `${text} 사진도`])).toBe(' 사진도')
  expect(follow([text => `앞에 ${text}`, text => `${text} 뒤에`])).toBe('앞에  뒤에')
  expect(follow([text => `${text.slice(0, 600)}[중간]${text.slice(600)}`])).toBe('[중간]')
  expect(follow([text => text.slice(3), text => `요약: ${text}`])).toBe('요약: ')
  expect(follow([text => `${text.slice(0, 10)}바꾼 말${text.slice(40)}`, text => `${text}?`])).toBe('바꾼 말?')
  expect(follow([text => text, text => `${text}`])).toBe('')
  for (const kept of [follow([text => `요약: ${text}`]), follow([text => `앞에 ${text}`, text => `${text} 뒤에`])]) expect(kept).not.toContain('현장 메모')
})

it.each(['first', 'group-porch-crew'])('a send that does not go through in room %s gives back its words and files ahead of what was typed since, however it fails, and an accepted one stays sent', async (room) => {
  const file = { id: 'quote-file', name: 'quote.pdf', size: 10 }
  const failures: Record<string, (store: ReturnType<typeof createBotThreads>) => Pick<EngramApi, 'chatSend' | 'chatSay' | 'onEvent' | 'chatAbort'>> = {
    rejected: () => ({ onEvent: () => () => undefined, chatSay: vi.fn(), chatSend: vi.fn(async () => { throw new Error('Offline') }) }),
    errored: store => {
      let listener: ((event: EngramEvent) => void) | undefined
      return { onEvent: next => { listener = next; return () => undefined }, chatSay: vi.fn(), chatSend: vi.fn(async () => { await Promise.resolve(); const event: EngramEvent = { type: 'chat:error', channel: botChannel(room), message: 'Engine gone' }; store.handleEvent(event); listener?.(event) }) }
    },
    queuedRefused: store => { store.begin(room, 'Earlier ask', [], false); return { onEvent: () => () => undefined, chatSay: vi.fn(async () => ({ ok: false })), chatSend: vi.fn(async () => { throw new Error('Busy') }) } },
    stoppedWhileQueued: store => { store.begin(room, 'Earlier ask', [], false); return { onEvent: () => () => undefined, chatSay: vi.fn(async () => { store.stop(room, 'Stopped.'); return { ok: false } }), chatSend: vi.fn() } },
  }
  for (const [how, make] of Object.entries(failures)) {
    const store = createBotThreads('first'), api = make(store)
    const sending = sendBotMessage(api, store, room, 'Compare the two roofing quotes', [file])
    store.setDraft(room, 'and the gutter one')
    await sending
    expect(store.thread(room), how).toMatchObject({ draft: 'Compare the two roofing quotes\nand the gutter one', attachments: [file] })
    expect(api.chatSend, how).toHaveBeenCalledTimes(how === 'stoppedWhileQueued' ? 0 : 1)
  }
  const store = createBotThreads('first')
  const api = { onEvent: () => () => undefined, chatSay: vi.fn(), chatSend: vi.fn(async () => undefined) }
  await sendBotMessage(api, store, room, 'Compare the two roofing quotes', [file])
  expect(store.thread(room)).toMatchObject({ draft: '', attachments: [] })
  expect(api.chatSend).toHaveBeenCalledTimes(1)
})

it('a message to a friend\'s bot that was refused, failed or never reached the app comes back with its files, and a delivered one stays sent', async () => {
  const room = 'friend-0a1b2c3d4e5f6789-bot', file = { id: 'deck-file', name: 'deck.png', size: 10 }
  for (const [how, roomSend] of Object.entries({ refused: async () => false, failed: async () => { throw new Error('Window closed') } })) {
    const store = createBotThreads('first')
    const sending = sendFriendMessage({ roomSend }, store, room, 'Is the deck stain dry yet?', [file])
    expect(store.thread(room), how).toMatchObject({ draft: '', attachments: [] })
    store.setDraft(room, 'no rush')
    await sending
    expect(store.thread(room), how).toMatchObject({ draft: 'Is the deck stain dry yet?\nno rush', attachments: [file] })
  }
  const store = createBotThreads('first'), roomSend = vi.fn(async () => true)
  await sendFriendMessage({ roomSend }, store, room, 'Is the deck stain dry yet?', [file])
  expect(roomSend).toHaveBeenCalledWith(room, 'Is the deck stain dry yet?', [file.id])
  expect(store.thread(room)).toMatchObject({ draft: '', attachments: [] })
})

const PHOTO = '0f8fad5b-d9cb-469f-a165-70867728950e-간판.png', LIST = '1c9e6679-7425-40de-944b-e07fc1f90ae7-목록.csv'
const BOTH = [{ id: PHOTO, name: '간판.png', size: 3 }, { id: LIST, name: '목록.csv', size: 3 }]

it.each([
  ['words', '두 개 비교해 줘', '두 개 비교해 줘\n\nAttached: 간판.png, 목록.csv'],
  ['nothing', '', 'Attached: 간판.png, 목록.csv'],
  ['the names of the files', '간판.png, 목록.csv', '간판.png, 목록.csv\n\nAttached: 간판.png, 목록.csv'],
  ['a line that reads like the file note', 'Attached: 간판.png, 목록.csv', 'Attached: 간판.png, 목록.csv\n\nAttached: 간판.png, 목록.csv'],
  ['words that end like the file note', '메일에 이렇게 써 줘\n\nAttached: 간판.png, 목록.csv', '메일에 이렇게 써 줘\n\nAttached: 간판.png, 목록.csv\n\nAttached: 간판.png, 목록.csv'],
])('typing %s beside two files sends, stores and shows exactly that, and the model is told which files came', async (_kind, typed, told) => {
  const paths = vaultPaths(root), store = createBotThreads('first'), chatSend = vi.fn<EngramApi['chatSend']>(async () => undefined)
  await sendBotMessage({ chatSend, onEvent: () => () => undefined } as unknown as EngramApi, store, 'first', typed, BOTH)
  const sent = chatSend.mock.calls[0]![0]
  expect(sent).toMatchObject({ message: typed, attachments: [PHOTO, LIST] })
  await appendBotTurn(paths, 'first', { role: 'user', text: sent.message, at: '2026-12-01T01:00:00.000Z', attachments: sent.attachments! })
  const kept = (await readBotTranscript(paths, 'first')).at(-1)!
  expect(kept.text).toBe(typed)
  expect(withAttached(kept.text, kept.attachments)).toBe(told)
  const reopened = createBotThreads('first')
  reopened.load('first', [kept])
  for (const thread of [store, reopened]) {
    const said = thread.thread('first').messages.find(one => one.role === 'user')!
    const drawn = renderToStaticMarkup(createElement(UserMessage, { text: said.text, attachments: said.attachments! }))
    expect(/<span class="chat-user-text">([^<]*)<\/span>/.exec(drawn)?.[1] ?? '').toBe(typed)
    expect(drawn.match(/data-testid="chat-file-card"/g)).toHaveLength(2)
  }
})

it('a message of files alone keeps the language the thread already has', () => {
  const file = { role: 'user', text: '', attachments: ['0f8fad5b-d9cb-469f-a165-70867728950e-invoice.pdf'] }
  expect(threadLang([{ role: 'user', text: '지난번 견적이랑 맞는지 봐 줘' }, file])).toBe('ko')
  expect(threadLang([{ role: 'user', text: 'Does this match the quote?' }, file])).toBe('en')
})

it('two messages of files alone sent while the bot works each keep their own place in line', () => {
  const store = createBotThreads('first')
  store.begin('first', '간판 문구 다듬어 줘')
  store.noteUser('first', '', [PHOTO])
  store.noteUser('first', '', [LIST])
  store.seatUser('first', '', 'i-photo', true, [PHOTO])
  store.seatUser('first', '', 'i-list', true, [LIST])
  expect(store.thread('first').messages.flatMap(one => one.inbox ? [[one.inbox, one.attachments]] : [])).toEqual([['i-photo', [PHOTO]], ['i-list', [LIST]]])
})

it('a reply to a message of files alone quotes the names of the files', () => {
  expect(replyQuote([{ role: 'user', id: 'm-1', text: '', attachments: [PHOTO, LIST] }], 'm-1', [], undefined, 'ko')?.text).toBe('간판.png, 목록.csv')
})
