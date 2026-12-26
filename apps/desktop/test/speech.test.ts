import './helpers/as-mac.js'
import { expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({
  heard: undefined as undefined | ((event: { onset: true } | { final: boolean; text: string } | { asset: number }) => void),
  assets: [] as Record<string, unknown>[],
  onAsset: undefined as undefined | (() => Promise<void>),
  helper: true,
  asked: undefined as string | undefined,
  off: [] as string[],
  cardChanged: (() => undefined) as (lane: string) => void,
  sent: [] as Record<string, unknown>[],
  onStop: undefined as undefined | (() => void),
  onStart: undefined as undefined | ((signal?: AbortSignal) => Promise<void>),
  micStatus: 'granted',
  appData: 'no-app-data',
  permission: undefined as undefined | ((signal?: AbortSignal) => Promise<'on' | 'off'>),
  handlers: {} as Record<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>,
}))
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => fake.appData },
  ipcMain: { handle: (name: string, handler: (typeof fake.handlers)[string]) => { fake.handlers[name] = handler } },
  systemPreferences: { getMediaAccessStatus: () => fake.micStatus, askForMediaAccess: async () => true },
}))
vi.mock('../src/main/desktop-permission.js', () => ({ permissionFailure: async () => ({}) }))
vi.mock('../src/main/desktop-permission-state.js', () => ({
  waitForPermission: (_lane: string, _failure: unknown, context: { signal?: AbortSignal }) => fake.permission!(context.signal),
  onPermissionCard: (changed: (lane: string) => void) => { fake.cardChanged = changed },
  permissionAsked: () => fake.asked,
  permissionsOff: async () => fake.off,
}))
vi.mock('../src/main/desktop-host.js', () => ({
  DesktopHost: class {
    static available() { return fake.helper }
    async speech() { return 'ready' }
    closed = false
    constructor(_revoked: unknown, heard: NonNullable<typeof fake.heard>) { fake.heard = event => { if (!this.closed) heard(event) } }
    close() { this.closed = true }
    async request(method: string, args: Record<string, unknown>, signal?: AbortSignal) {
      if (method === 'speechAsset') { fake.assets.push(args); await fake.onAsset?.(); return { state: 'ready' } }
      fake.sent.push({ method, ...args })
      if (args['do'] === 'stop') fake.onStop?.()
      if (args['do'] === 'start') await fake.onStart?.(signal)
      return { listening: args['do'] === 'start' }
    }
  },
}))
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerSpeechIpc, speechInput } from '../src/main/speech.js'
import { personSounded, personSpoke } from '../src/main/voice-onset.js'
import { stopAsked } from '../src/main/locale/stop-words.js'
import type { EngramEvent } from '../src/shared/types.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'start', language: 'ko' }])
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

it('the first sound only holds a live app run in that room; the first heard words end it, before the final arrives', async () => {
  const order: string[] = []
  const listen = speechInput(async (_room, text) => { order.push(`final:${text}`) })
  await listen('b', true)
  const run = new AbortController(), other = new AbortController()
  const held = personSounded('bot-b', run.signal).then(() => order.push('hold'))
  const bumped = personSpoke('bot-b', run.signal).then(() => order.push('bump'))
  void personSpoke('bot-c', other.signal).then(() => order.push('other room'))
  void personSounded('bot-c', other.signal).then(() => order.push('other room'))
  fake.heard!({ onset: true })
  await held
  fake.heard!({ final: false, text: '  ' })
  await settle()
  expect(order).toEqual(['hold'])
  fake.heard!({ final: false, text: '그냥' })
  await bumped
  fake.heard!({ final: true, text: '그냥 살구로 바꿔' })
  await settle()
  expect(order).toEqual(['hold', 'bump', 'final:그냥 살구로 바꿔'])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }])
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

const windowSpeech = (host: { busy?: boolean; ai?: boolean; korean?: boolean; system?: number } = {}) => {
  fake.sent.length = 0
  fake.assets.length = 0
  const said: string[] = [], fromPill: string[] = [], shown: unknown[] = [], pills: unknown[] = [], setups: unknown[] = [], failed: unknown[] = [], asides: string[] = [], stops: string[] = []
  const seen: ((event: EngramEvent) => void)[] = []
  const voice = registerSpeechIpc({
    stop: async channel => { stops.push(channel) },
    watch: one => { seen.push(one) },
    primary: async () => 'p',
    signedIn: async () => host.ai !== false,
    korean: async () => host.korean !== false,
    system: () => host.system ?? 26,
    typed: () => undefined,
    friendRoom: () => false,
    friend: async () => undefined,
    busy: () => host.busy === true,
    say: async (channel, text) => { asides.push(`${channel}:${text}`); return { ok: true } },
    start: async (room, text, pill) => { said.push(`${room}:${text}`); if (pill) fromPill.push(text) },
  }, event => {
    if (event.type === 'speech:listening') shown.push(event.pill ? `${event.room} pill` : event.room)
    if (event.type === 'pill:open') pills.push(event.room)
    if (event.type === 'pill:setup') setups.push(event.item)
    if (event.type === 'speech:failed') failed.push([event.room, event.pill === true, event.cause])
  })
  const listen = (sender: EventEmitter, room: string | null) => fake.handlers['speech:listen']!({ sender }, room, true)
  const watching = (sender: EventEmitter) => ['destroyed', 'did-navigate', 'render-process-gone'].map(name => sender.listenerCount(name))
  const tell = (event: EngramEvent): void => { for (const one of seen) one(event) }
  return { said, fromPill, shown, pills, setups, failed, asides, stops, tell, voice, listen, watching }
}

it('Esc stops a run the pill started, once, also after the pill has closed, and never a run it did not start', async () => {
  const host = { busy: false }
  const { voice, stops, tell } = windowSpeech(host)
  expect(voice.escape()).toBe(true)
  host.busy = true
  expect(voice.escape()).toBe(true)
  expect(stops).toEqual([])
  host.busy = false
  await voice.open()
  expect(voice.escape()).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await voice.say('찬장 정리 앱에 간장 적어 줘')).toBe(true)
  host.busy = true
  expect(voice.escape()).toBe(false)
  expect(voice.escape()).toBe(false)
  expect(stops).toEqual(['bot-p'])
  await vi.advanceTimersByTimeAsync(1000)
  voice.close()
  expect(voice.escape()).toBe(false)
  expect(stops).toEqual(['bot-p', 'bot-p'])
  await vi.advanceTimersByTimeAsync(1000)
  host.busy = false
  tell({ type: 'bot:working', channel: 'bot-p', working: false })
  host.busy = true
  expect(voice.escape()).toBe(true)
  expect(stops).toEqual(['bot-p', 'bot-p'])
})

it('a stop of the pill lane turns the microphone off, and speech never answers a card: heard words only go to the bot as a message', async () => {
  const host = { busy: true }
  const { voice, asides, said, shown } = windowSpeech(host)
  await voice.open()
  fake.heard!({ final: true, text: '응' })
  await settle()
  expect(asides).toEqual(['bot-p:응'])
  expect(said).toEqual([])
  expect(Object.keys(fake.handlers).filter(name => name.startsWith('tasks:'))).toEqual([])
  voice.stopped('bot-p')
  await settle()
  expect(shown).toEqual(['p pill', null])
  expect(fake.sent.map(sent => sent['do'])).toEqual(['start', 'stop'])
})

it('closing a room window does not end a session the pill started, and the pill session takes over from the room', async () => {
  const { said, shown, voice, listen, watching } = windowSpeech()
  const room = new EventEmitter()
  await listen(room, 'a')
  await voice.open()
  expect(watching(room)).toEqual([0, 0, 0])
  room.emit('destroyed')
  await settle()
  fake.heard!({ final: true, text: '모레 세탁소 몇 시까지 하더라' })
  await settle()
  expect(fake.sent.map(sent => sent['do'])).toEqual(['start', 'stop', 'start'])
  expect(shown).toEqual(['a', 'p pill'])
  expect(said).toEqual(['p:모레 세탁소 몇 시까지 하더라'])
  expect(voice.held()).toBe(true)
  voice.close()
  await settle()
  expect(fake.sent.map(sent => sent['do'])).toEqual(['start', 'stop', 'start', 'stop'])
  expect(shown).toEqual(['a', 'p pill', null])
  expect(voice.held()).toBe(false)
})

it('a room that starts listening ends the pill session, and closing the pill afterwards leaves the room listening', async () => {
  const { said, shown, voice, listen } = windowSpeech()
  const room = new EventEmitter()
  await voice.open()
  await listen(room, 'a')
  voice.close()
  await settle()
  fake.heard!({ final: true, text: '방에서 한 말' })
  await settle()
  expect(fake.sent.map(sent => sent['do'])).toEqual(['start', 'stop', 'start'])
  expect(shown).toEqual(['p pill', 'a'])
  expect(said).toEqual(['a:방에서 한 말'])
  await listen(room, null)
})

it('words typed into the pill and words spoken to it take the same way to the primary bot, also while it is busy', async () => {
  const idle = windowSpeech()
  await idle.voice.open()
  expect(await idle.voice.say('  장 볼 것 적어 둔 거 보여 줘 ')).toBe(true)
  expect(idle.said).toEqual(['p:장 볼 것 적어 둔 거 보여 줘'])
  expect(idle.asides).toEqual([])
  idle.voice.close()
  const busy = windowSpeech({ busy: true })
  await busy.voice.open()
  fake.heard!({ final: true, text: '우유도 넣어 줘' })
  await settle()
  await busy.voice.say('달걀도')
  expect(busy.asides).toEqual(['bot-p:우유도 넣어 줘', 'bot-p:달걀도'])
  expect(busy.said).toEqual([])
  busy.voice.close()
  await settle()
  await expect(busy.voice.say('닫힌 뒤')).rejects.toThrow('Enter a message.')
  for (const text of ['', '  ', 7]) await expect(idle.voice.say(text)).rejects.toThrow('Enter a message.')
})

it('what is typed into the pill or spoken to it is marked as the pill\'s, and what a room\'s own microphone hears is not', async () => {
  const { voice, listen, said, fromPill } = windowSpeech()
  await voice.open()
  await voice.say('계산기 앱 열어서 십이 곱하기 삼 눌러 줘')
  fake.heard!({ final: true, text: '메모 앱 맨 위 줄에 우산 적어 줘' })
  await settle()
  expect(fromPill).toEqual(['계산기 앱 열어서 십이 곱하기 삼 눌러 줘', '메모 앱 맨 위 줄에 우산 적어 줘'])
  await listen(new EventEmitter(), 'p')
  fake.heard!({ final: true, text: '달력 앱에서 내일 일정 보여 줘' })
  await settle()
  expect(said.at(-1)).toBe('p:달력 앱에서 내일 일정 보여 줘')
  expect(fromPill).toHaveLength(2)
})

it('with no AI signed in the pill opens saying so, the microphone stays off and nothing typed is sent', async () => {
  const { said, asides, pills, setups, shown, voice } = windowSpeech({ ai: false })
  await voice.open()
  expect(await voice.say('이건 가면 안 돼요')).toBe(false)
  expect(fake.sent).toEqual([])
  expect(shown).toEqual([])
  expect(pills).toEqual(['p'])
  expect(setups).toEqual([{ kind: 'signIn' }, { kind: 'signIn' }])
  expect([...said, ...asides]).toEqual([])
  expect(await fake.handlers['pill:state']!({})).toEqual({ room: 'p', listening: false, setup: { kind: 'signIn' } })
  voice.close()
})

it('a pill that asks for its state while the first readiness check is still running is told the room that opened meanwhile, not the closed pill it asked about', async () => {
  const { voice, pills } = windowSpeech()
  let ready = (): void => undefined
  fake.onAsset = () => new Promise<void>(resolve => { ready = resolve })
  const asked = fake.handlers['pill:state']!({})
  const opening = voice.open()
  await settle()
  expect(pills).toEqual(['p'])
  ready()
  fake.onAsset = undefined
  expect(await asked).toMatchObject({ room: 'p', setup: null })
  await opening
  expect(await fake.handlers['pill:state']!({})).toEqual({ room: 'p', listening: true, setup: null })
  voice.close()
})

it('a stop of the pill lane turns the microphone off, and a stop of another lane does not', async () => {
  const { shown, voice } = windowSpeech()
  await voice.open()
  voice.stopped('bot-other')
  await settle()
  expect(shown).toEqual(['p pill'])
  voice.stopped('bot-p')
  await settle()
  expect(shown).toEqual(['p pill', null])
  expect(fake.sent.map(sent => sent['do'])).toEqual(['start', 'stop'])
})

it('the helper is told to listen from one place only, and that place is reached through the one session', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const dir = new URL('../src/main/', import.meta.url)
  const sources = (readdirSync(dir, { recursive: true }) as string[]).filter(file => file.endsWith('.ts')).map(file => [file, readFileSync(new URL(file, dir), 'utf8')] as const)
  expect(sources.filter(([, source]) => source.includes("do: 'start'")).map(([file]) => file)).toEqual(['speech.ts'])
  expect(sources.filter(([, source]) => /\bspeechInput\(/.test(source)).map(([file]) => file)).toEqual(['speech.ts'])
  const own = sources.find(([file]) => file === 'speech.ts')![1]
  expect(own.match(/\bspeechInput\(/g)).toHaveLength(2)
  expect(own.match(/[^.\w](?:real|listen)\(/g) ?? []).toEqual([' listen(', ' real('])
  expect(own).toContain('listeningSession(async (next, korean) => {\n    await real(next, korean)')
  expect(own).not.toMatch(/surfaceRoom|BrowserWindow/)
})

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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'stop' }])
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
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }, { method: 'listen', do: 'stop' }, { method: 'listen', do: 'start', language: 'ko' }])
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

it('a refused microphone shows on the pill with the pane to open, and listening starts by itself once it is allowed', async () => {
  const { shown, setups, voice } = windowSpeech()
  fake.micStatus = 'denied'
  let allow: (state: 'on' | 'off') => void = () => undefined
  fake.permission = () => new Promise(resolve => { allow = resolve })
  const opening = voice.open()
  await settle()
  fake.asked = 'microphone'
  fake.cardChanged('bot-p')
  await settle()
  expect(setups.at(-1)).toEqual({ kind: 'permission', name: 'microphone' })
  expect(voice.held()).toBe(true)
  expect(fake.sent).toEqual([])
  fake.asked = undefined
  fake.cardChanged('bot-p')
  allow('on')
  await opening
  await settle()
  expect(setups.at(-1)).toBeNull()
  expect(shown).toEqual(['p pill'])
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko' }])
  fake.micStatus = 'granted'
  fake.permission = undefined
  voice.close()
})

it('a microphone still refused when the wait ends gives the pill one cause, and the pill is no longer held open', async () => {
  const { failed, voice } = windowSpeech()
  fake.micStatus = 'denied'
  fake.permission = async () => 'off'
  await expect(voice.open()).rejects.toThrow('Microphone')
  expect(failed).toEqual([['p', true, 'microphone']])
  expect(voice.held()).toBe(false)
  fake.micStatus = 'granted'
  fake.permission = undefined
  voice.close()
})

it('what is typed into the pill while a permission is still missing is sent once, and not again when listening starts', async () => {
  const { said, voice } = windowSpeech()
  fake.micStatus = 'denied'
  let allow: (state: 'on' | 'off') => void = () => undefined
  fake.permission = () => new Promise(resolve => { allow = resolve })
  const opening = voice.open()
  await settle()
  expect(await voice.say('베란다 화분 물 주는 날 적어 둬')).toBe(true)
  allow('on')
  await opening
  await settle()
  expect(said).toEqual(['p:베란다 화분 물 주는 날 적어 둬'])
  fake.micStatus = 'granted'
  fake.permission = undefined
  voice.close()
})

it('speech is recognized in the app\'s language: the asset and the listening are asked for in Korean or in English', async () => {
  for (const [korean, language] of [[true, 'ko'], [false, 'en']] as const) {
    const { voice } = windowSpeech({ korean })
    await voice.open()
    expect(fake.assets).toEqual([{ language, install: false }, { language }])
    expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language }])
    voice.close()
    await settle()
  }
})

it('the speech download reports whole percents once each, on the pill as its setup line, and is cleared when it ends', async () => {
  const { setups, voice } = windowSpeech()
  const events: unknown[] = []
  fake.onAsset = async () => { if (fake.assets.at(-1)!['install'] === false) return; for (const asset of [0.4, 0.404, 0.41, 1]) { fake.heard!({ asset }); await settle() } }
  await voice.open()
  fake.onAsset = undefined
  await settle()
  for (const item of setups) if (item) events.push(item)
  expect(events).toEqual([{ kind: 'speech', percent: 40 }, { kind: 'speech', percent: 41 }, { kind: 'speech', percent: 100 }])
  expect(setups.at(-1)).toBeNull()
  voice.close()
})

it('a start that fails says why by a cause code, and a start the person cancelled says nothing', async () => {
  const causes = async (ears: Partial<Record<'microphone' | 'fetch' | 'start', () => Promise<unknown>>>, stop = false): Promise<unknown[]> => {
    const shown: unknown[] = []
    const listen = speechInput(async () => undefined, event => { if (event.type === 'speech:failed') shown.push(event.cause) }, () => ({
      microphone: async () => { await ears.microphone?.(); return true },
      fetch: async () => { await ears.fetch?.() },
      start: async () => { await ears.start?.() },
      stop: async () => undefined,
    }))
    const started = listen('a', true).catch(() => undefined)
    if (stop) void listen(null, true)
    await started
    return shown
  }
  expect(await causes({ fetch: async () => { throw new Error('socket hang up') } })).toEqual(['download'])
  expect(await causes({ start: async () => { throw new Error('speech_unavailable: On-device speech recognition is not available on this computer') } })).toEqual(['unavailable'])
  expect(await causes({ start: async () => { throw new Error('Allow Openus in System Settings → Privacy & Security → Microphone') } })).toEqual(['microphone'])
  expect(await causes({ start: async () => { throw new Error('pipe closed') } })).toEqual(['failed'])
  let release = (): void => undefined
  expect(await causes({ fetch: () => new Promise<void>((_resolve, reject) => { release = () => reject(new Error('stopped')) }).finally(() => undefined), microphone: async () => { setImmediate(() => release()) } }, true)).toEqual([])
})

it('a missing helper is said on the pill and in the status, and the microphone is not started', async () => {
  fake.helper = false
  const gone = windowSpeech()
  await gone.voice.open()
  expect(gone.setups).toEqual([{ kind: 'helper' }])
  expect(await fake.handlers['setup:missing']!({})).toEqual([{ kind: 'helper' }])
  expect(fake.sent).toEqual([])
  gone.voice.close()
  fake.helper = true
})

it('a walk start is given the clip folder and never reaches a microphone check, and a normal start never gets the folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'walk-speech-'))
  const profile = join(root, 'moved'), usual = join(root, 'desktop')
  mkdirSync(join(profile, 'walk', 'speech'), { recursive: true })
  mkdirSync(join(usual, 'walk', 'speech'), { recursive: true })
  const asked: string[] = []
  fake.appData = root
  fake.micStatus = 'denied'
  fake.permission = async () => { asked.push('microphone'); return 'off' }
  try {
    process.env['ENGRAM_USERDATA'] = profile
    fake.sent.length = 0
    const walk = speechInput(async () => undefined)
    await walk('a', true)
    await walk(null, true)
    expect(fake.sent).toEqual([{ method: 'listen', do: 'start', language: 'ko', clips: join(profile, 'walk', 'speech') }, { method: 'listen', do: 'stop' }])
    expect(asked).toEqual([])
    for (const override of [undefined, usual]) {
      if (override) process.env['ENGRAM_USERDATA'] = override
      else delete process.env['ENGRAM_USERDATA']
      fake.sent.length = 0
      asked.length = 0
      await expect(speechInput(async () => undefined)('a', true)).rejects.toThrow(/Microphone/)
      expect(asked).toEqual(['microphone'])
      expect(fake.sent.filter(sent => sent['do'] === 'start')).toEqual([])
    }
  } finally {
    delete process.env['ENGRAM_USERDATA']
    fake.appData = 'no-app-data'
    fake.micStatus = 'granted'
    fake.permission = undefined
    rmSync(root, { recursive: true, force: true })
  }
})
