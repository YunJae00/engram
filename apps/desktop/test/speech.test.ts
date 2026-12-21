import './helpers/as-mac.js'
import { expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({
  heard: undefined as undefined | ((event: { onset: true } | { final: boolean; text: string }) => void),
  sent: [] as Record<string, unknown>[],
  onStop: undefined as undefined | (() => void),
  onStart: undefined as undefined | ((signal?: AbortSignal) => Promise<void>),
  micStatus: 'granted',
  permission: undefined as undefined | ((signal?: AbortSignal) => Promise<'on' | 'off'>),
  handlers: {} as Record<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>,
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  ipcMain: { handle: (name: string, handler: (typeof fake.handlers)[string]) => { fake.handlers[name] = handler } },
  systemPreferences: { getMediaAccessStatus: () => fake.micStatus, askForMediaAccess: async () => true },
}))
vi.mock('../src/main/desktop-permission.js', () => ({ permissionFailure: async () => ({}) }))
vi.mock('../src/main/desktop-permission-state.js', () => ({
  waitForPermission: (_lane: string, _failure: unknown, context: { signal?: AbortSignal }) => fake.permission!(context.signal),
}))
vi.mock('../src/main/desktop-host.js', () => ({
  DesktopHost: class {
    closed = false
    constructor(_revoked: unknown, heard: NonNullable<typeof fake.heard>) { fake.heard = event => { if (!this.closed) heard(event) } }
    close() { this.closed = true }
    async request(method: string, args: Record<string, unknown>, signal?: AbortSignal) {
      fake.sent.push({ method, ...args })
      if (args['do'] === 'stop') fake.onStop?.()
      if (args['do'] === 'start') await fake.onStart?.(signal)
      return { listening: args['do'] === 'start' }
    }
  },
}))
import { EventEmitter } from 'node:events'
import { registerSpeechIpc, speechInput } from '../src/main/speech.js'
import { personSpoke } from '../src/main/voice-onset.js'
import { stopAsked } from '../src/main/locale/stop-words.js'

const saidTo = () => {
  const said: string[] = []
  return { said, say: async (room: string, text: string) => { said.push(`${room}:${text}`) } }
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

it('a final the helper flushes while listening stops is still said in the room, and nothing after the stop is', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  await listen('a', true)
  fake.onStop = () => fake.heard!({ final: true, text: '대구도 넣어 줘' })
  await listen(null, true)
  fake.onStop = undefined
  fake.heard!({ final: true, text: '늦게 온 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }])
  expect(said).toEqual(['a:대구도 넣어 줘'])
})

it('starting in another room ends the first session first, so its flushed final stays in the first room', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  await listen('a', true)
  fake.heard!({ final: true, text: '첫 방 말' })
  fake.onStop = () => fake.heard!({ final: true, text: '끝에 잡힌 말' })
  await listen('b', true)
  fake.onStop = undefined
  fake.heard!({ final: true, text: '둘째 방 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }])
  expect(said).toEqual(['a:첫 방 말', 'a:끝에 잡힌 말', 'b:둘째 방 말'])
})

it('starts asked at once run one after another, and the same room again keeps its session', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  fake.onStop = () => fake.heard!({ final: true, text: '사이에 들린 말' })
  await Promise.all([listen('c', true), listen('d', true), listen('d', true)])
  fake.onStop = undefined
  fake.heard!({ final: true, text: '마지막 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }, { method: 'listen', do: 'start' }])
  expect(said).toEqual(['c:사이에 들린 말', 'd:마지막 말'])
})

it('finals are said in order even when saying one takes a while', async () => {
  const said: string[] = []
  let open = (): void => undefined
  const listen = speechInput(async (room, text) => { if (!said.length) await new Promise<void>(resolve => { open = resolve }); said.push(`${room}:${text}`) })
  await listen('e', true)
  fake.heard!({ final: true, text: '하나' })
  fake.heard!({ final: true, text: '둘' })
  await settle()
  open()
  await settle()
  await settle()
  expect(said).toEqual(['e:하나', 'e:둘'])
  await listen(null, true)
})

it('the first voiced sound ends a live app run in that room before the final arrives', async () => {
  const order: string[] = []
  const listen = speechInput(async (_room, text) => { order.push(`final:${text}`) })
  await listen('b', true)
  const run = new AbortController(), other = new AbortController()
  const bumped = personSpoke('bot-b', run.signal).then(() => order.push('bump'))
  void personSpoke('bot-c', other.signal).then(() => order.push('other room'))
  fake.heard!({ onset: true })
  await bumped
  fake.heard!({ final: true, text: '그냥 애플로 바꿔' })
  await settle()
  expect(order).toEqual(['bump', 'final:그냥 애플로 바꿔'])
  run.abort(); other.abort()
  await listen(null, true)
})

it('partials and empty finals are never said, and a spoken stop word is said as the exact stop text', async () => {
  const { said, say } = saidTo()
  const listen = speechInput(say)
  await listen('a', true)
  fake.heard!({ final: false, text: '멈' })
  fake.heard!({ final: true, text: '  ' })
  fake.heard!({ final: true, text: ' 멈춰. ' })
  await settle()
  expect(said).toEqual(['a:멈춰.'])
  expect(stopAsked('멈춰.')).toBe(true)
  await listen(null, true)
})

const aborted = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }))

it('a start that times out or fails tells the helper to stop, and words it catches later go nowhere', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  fake.onStart = async () => { throw new DOMException('no answer in time', 'TimeoutError') }
  await expect(listen('a', true)).rejects.toThrow('no answer in time')
  fake.onStart = undefined
  fake.heard!({ final: true, text: '늦게 켜진 마이크' })
  await listen('b', true)
  fake.heard!({ final: true, text: '새 방 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }])
  expect(said).toEqual(['b:새 방 말'])
  await listen(null, true)
})

it('a stop while the helper is still getting ready cancels that start at once and stops the helper', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  fake.onStart = signal => aborted(signal)
  const starting = listen('a', true).catch((error: unknown) => error)
  await settle()
  await listen(null, true)
  fake.onStart = undefined
  expect(await starting).toBeInstanceOf(DOMException)
  fake.heard!({ final: true, text: '멈춘 뒤 들린 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }])
  expect(said).toEqual([])
})

it('a start cancelled or timed out after the helper began listening keeps its room until the helper stops, so the flushed final lands there', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  fake.onStart = signal => aborted(signal)
  fake.onStop = () => fake.heard!({ final: true, text: '취소 전에 한 말' })
  const starting = listen('a', true).catch((error: unknown) => error)
  await settle()
  await listen(null, true)
  expect(await starting).toBeInstanceOf(DOMException)
  fake.onStart = async () => { throw new DOMException('no answer in time', 'TimeoutError') }
  fake.onStop = () => fake.heard!({ final: true, text: '늦은 답 전에 한 말' })
  await expect(listen('b', true)).rejects.toThrow('no answer in time')
  fake.onStart = undefined
  fake.onStop = undefined
  fake.heard!({ final: true, text: '멈춘 뒤 들린 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }])
  expect(said).toEqual(['a:취소 전에 한 말', 'b:늦은 답 전에 한 말'])
})

it('a stop while the microphone permission is still being asked never turns the microphone on', async () => {
  fake.sent.length = 0
  fake.micStatus = 'denied'
  fake.permission = async signal => { await aborted(signal); return 'on' }
  const { said, say } = saidTo()
  const listen = speechInput(say)
  const starting = listen('a', true).catch((error: unknown) => error)
  await settle()
  await listen(null, true)
  expect(await starting).toBeInstanceOf(DOMException)
  fake.micStatus = 'granted'
  fake.permission = undefined
  await listen('b', true)
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }])
  expect(said).toEqual([])
  await listen(null, true)
})

it('a stop that fails or times out retires that helper, so its late words never land in the next room', async () => {
  fake.sent.length = 0
  const { said, say } = saidTo()
  const listen = speechInput(say)
  await listen('a', true)
  const first = fake.heard!
  fake.onStop = () => { throw new DOMException('no answer in time', 'TimeoutError') }
  await expect(listen('b', true)).rejects.toThrow('no answer in time')
  fake.onStop = undefined
  await listen('b', true)
  first({ final: true, text: '아직 끝나던 말' })
  fake.heard!({ final: true, text: '새 방 말' })
  fake.onStop = () => { throw new Error('helper failed') }
  await expect(listen(null, true)).rejects.toThrow('helper failed')
  fake.onStop = undefined
  fake.heard!({ final: true, text: '멈춘 뒤 들린 말' })
  await listen('c', true)
  first({ final: true, text: '더 늦은 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }])
  expect(said).toEqual(['b:새 방 말'])
  await listen(null, true)
})

it('heard words are shown in the room listening is bound to, partials included, and the onset shows nothing', async () => {
  fake.sent.length = 0
  const shown: unknown[] = []
  const { said, say } = saidTo()
  const listen = speechInput(say, event => shown.push(event))
  await listen('a', true)
  fake.heard!({ onset: true })
  fake.heard!({ final: false, text: '내일 회' })
  fake.heard!({ final: true, text: '내일 회의 잡아 줘' })
  await listen(null, true)
  fake.heard!({ final: false, text: '멈춘 뒤' })
  await settle()
  expect(shown).toEqual([{ type: 'speech:heard', room: 'a', text: '내일 회', final: false }, { type: 'speech:heard', room: 'a', text: '내일 회의 잡아 줘', final: true }])
  expect(said).toEqual(['a:내일 회의 잡아 줘'])
})

const windowSpeech = () => {
  fake.sent.length = 0
  const said: string[] = [], shown: unknown[] = []
  registerSpeechIpc({
    friendRoom: () => false,
    friend: async () => undefined,
    busy: () => false,
    say: async () => ({ ok: true }),
    start: async (room, text) => { said.push(`${room}:${text}`) },
  }, event => { if (event.type === 'speech:listening') shown.push(event.room) })
  const listen = (sender: EventEmitter, room: string | null) => fake.handlers['speech:listen']!({ sender }, room, true)
  const watching = (sender: EventEmitter) => ['destroyed', 'did-navigate', 'render-process-gone'].map(name => sender.listenerCount(name))
  return { said, shown, listen, watching }
}

it('closing, reloading or losing the window that listens stops the microphone and lets go of that window', async () => {
  const { said, shown, listen, watching } = windowSpeech()
  for (const leaving of ['destroyed', 'did-navigate', 'render-process-gone']) {
    const room = new EventEmitter()
    await listen(room, 'a')
    expect(watching(room)).toEqual([1, 1, 1])
    room.emit(leaving)
    await settle()
    expect(watching(room)).toEqual([0, 0, 0])
    fake.heard!({ final: true, text: '창 닫힌 뒤 들린 말' })
    await settle()
  }
  expect(fake.sent.map(sent => sent['do'])).toEqual(['start', 'stop', 'stop', 'start', 'stop', 'stop', 'start', 'stop'])
  expect(shown).toEqual(['a', null, 'a', null, 'a', null])
  expect(said).toEqual([])
})

it('a window closed while the microphone is still starting cancels that start and stops the helper', async () => {
  const { said, shown, listen, watching } = windowSpeech()
  const room = new EventEmitter()
  fake.onStart = signal => aborted(signal)
  const starting = listen(room, 'a').catch((error: unknown) => error)
  await settle()
  room.emit('destroyed')
  expect(await starting).toBeInstanceOf(DOMException)
  fake.onStart = undefined
  await settle()
  fake.heard!({ final: true, text: '닫힌 뒤 들린 말' })
  await settle()
  expect(watching(room)).toEqual([0, 0, 0])
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }])
  expect(shown).toEqual([null, null])
  expect(said).toEqual([])
})

it('closing a window that no longer listens leaves the other window listening, and a stop lets go of the listening window', async () => {
  const { said, shown, listen, watching } = windowSpeech()
  const first = new EventEmitter(), second = new EventEmitter(), idle = new EventEmitter()
  await listen(first, 'a')
  await listen(second, 'b')
  expect(watching(first)).toEqual([0, 0, 0])
  first.emit('destroyed')
  idle.emit('destroyed')
  fake.heard!({ final: true, text: '둘째 창 말' })
  await settle()
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start' }])
  await listen(first, null)
  expect(watching(second)).toEqual([0, 0, 0])
  expect(shown).toEqual(['a', 'b', null])
  expect(said).toEqual(['b:둘째 창 말'])
})

it('a start that fails lets go of its window', async () => {
  const { listen, watching } = windowSpeech()
  const room = new EventEmitter()
  fake.onStart = async () => { throw new Error('helper failed') }
  await expect(listen(room, 'a')).rejects.toThrow('helper failed')
  fake.onStart = undefined
  expect(watching(room)).toEqual([0, 0, 0])
})
