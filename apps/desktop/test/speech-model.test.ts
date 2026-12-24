import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ fetch: vi.fn(), userData: '' }))
vi.mock('electron', () => ({ net: { fetch: fake.fetch }, app: { getPath: () => fake.userData } }))
import { fetchModel, speechModel } from '../src/main/speech-model.js'
import pins from '../src/main/speech-model.json'

afterEach(() => fake.fetch.mockReset())
async function root() { const parent = join(process.cwd(), 'tmp'); await mkdir(parent, { recursive: true }); return mkdtemp(join(parent, 'speech-model-')) }
const file = (name: string, text: string) => ({ name, url: `https://models.example/${name}`, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') })

it('keeps a downloaded file only when its size and checksum match, and a later try starts clean', async () => {
  const dir = await root()
  const voice = file('voice.onnx', 'voice weights')
  fake.fetch.mockImplementation(async () => new Response('voice weighs!'))
  await expect(fetchModel(dir, [voice])).rejects.toThrow('damaged')
  expect(await readdir(dir)).toEqual([])
  fake.fetch.mockImplementation(async () => new Response('voice weights and more'))
  await expect(fetchModel(dir, [voice])).rejects.toThrow('larger')
  expect(await readdir(dir)).toEqual([])
  fake.fetch.mockImplementation(async () => new Response('voice weights'))
  await fetchModel(dir, [voice])
  expect(fake.fetch).toHaveBeenLastCalledWith('https://models.example/voice.onnx', { credentials: 'omit' })
  expect(await readFile(join(dir, 'voice.onnx'), 'utf8')).toBe('voice weights')
  expect(await readdir(dir)).toEqual(['voice.onnx'])
})

const cut = (text: string) => { let sent = false; return new Response(new ReadableStream({ pull(controller) { if (sent) controller.error(new Error('socket closed')); else { sent = true; controller.enqueue(new TextEncoder().encode(text)) } } })) }

it('a download that was cut off goes on from where it was, reports its progress, and complete files are not fetched again', async () => {
  const dir = await root()
  const words = file('words.txt', 'first half, second half'), gate = file('gate.onnx', 'gate')
  await writeFile(join(dir, 'gate.onnx'), 'gate')
  fake.fetch.mockImplementation(async () => cut('first half,'))
  await expect(fetchModel(dir, [gate, words])).rejects.toThrow('socket closed')
  expect((await readdir(dir)).sort()).toEqual(['gate.onnx', 'words.txt.part'])
  const seen: number[] = []
  fake.fetch.mockImplementation(async () => new Response(' second half', { status: 206 }))
  await fetchModel(dir, [gate, words], fraction => seen.push(Math.round(fraction * 100)))
  expect(fake.fetch).toHaveBeenLastCalledWith(words.url, { credentials: 'omit', headers: { range: 'bytes=11-' } })
  expect(fake.fetch).toHaveBeenCalledTimes(2)
  expect(await readFile(join(dir, 'words.txt'), 'utf8')).toBe('first half, second half')
  expect((await readdir(dir)).sort()).toEqual(['gate.onnx', 'words.txt'])
  expect(seen).toEqual([15, 56, 100])
})

it('a resumed download still fails on a bad checksum and then starts clean, and a server that sends the whole file again is taken from its start', async () => {
  const dir = await root()
  const words = file('words.txt', 'first half, second half')
  fake.fetch.mockImplementation(async () => cut('first half,'))
  await expect(fetchModel(dir, [words])).rejects.toThrow('socket closed')
  fake.fetch.mockImplementation(async () => new Response(' second hall', { status: 206 }))
  await expect(fetchModel(dir, [words])).rejects.toThrow('damaged')
  expect(await readdir(dir)).toEqual([])
  fake.fetch.mockImplementation(async () => cut('first half,'))
  await expect(fetchModel(dir, [words])).rejects.toThrow('socket closed')
  fake.fetch.mockImplementation(async () => new Response('first half, second half'))
  await fetchModel(dir, [words])
  expect(await readFile(join(dir, 'words.txt'), 'utf8')).toBe('first half, second half')
  expect(await readdir(dir)).toEqual(['words.txt'])
})

it('a file damaged or replaced at the same size is fetched again, and never stays when the new download fails', async () => {
  const dir = await root()
  const voice = file('voice.onnx', 'voice weights'), gate = file('gate.onnx', 'gate')
  fake.fetch.mockImplementation(async (url: string) => new Response(url === voice.url ? 'voice weights' : 'gate'))
  await fetchModel(dir, [voice, gate])
  await writeFile(join(dir, 'voice.onnx'), 'voice weighed')
  await fetchModel(dir, [voice, gate])
  expect(fake.fetch.mock.calls.map(([url]) => url)).toEqual([voice.url, gate.url, voice.url])
  expect(await readFile(join(dir, 'voice.onnx'), 'utf8')).toBe('voice weights')
  await writeFile(join(dir, 'voice.onnx'), 'other weights')
  fake.fetch.mockImplementation(async () => new Response('', { status: 503 }))
  await expect(fetchModel(dir, [voice, gate])).rejects.toThrow('503')
  expect(await readdir(dir)).toEqual(['gate.onnx'])
})

it('files in the profile folder with only the pinned sizes are not taken for the pinned model', async () => {
  fake.userData = await root()
  const dir = join(fake.userData, 'speech-model')
  await mkdir(dir)
  for (const pinned of pins.files) {
    expect(pinned.url).toMatch(/^https:\/\//)
    await writeFile(join(dir, pinned.name), '')
    await truncate(join(dir, pinned.name), pinned.size)
  }
  fake.fetch.mockImplementation(async () => new Response('short'))
  await expect(speechModel(new AbortController().signal)).rejects.toThrow('cut off')
  expect(fake.fetch.mock.calls.map(([url]) => url)).toEqual([pins.files[0]!.url])
  expect(await readdir(dir)).not.toContain(pins.files[0]!.name)
})

it('giving up on the wait does not cancel the download, and a press meanwhile joins that same download', async () => {
  fake.userData = await root()
  const [voice] = pins.files
  let release = (): void => undefined
  const asked = new Promise<void>(called => fake.fetch.mockImplementation(() => new Promise(resolve => { release = () => resolve(new Response('short')); called() })))
  const waiting = new AbortController()
  const first = speechModel(waiting.signal)
  waiting.abort(new Error('person stopped'))
  await expect(first).rejects.toThrow('person stopped')
  await asked
  release()
  await expect(speechModel(new AbortController().signal)).rejects.toThrow('cut off')
  expect(fake.fetch).toHaveBeenCalledTimes(1)
  expect(fake.fetch.mock.calls[0]![0]).toBe(voice!.url)
})
