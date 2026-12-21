import { expect, it, vi } from 'vitest'
const fake = vi.hoisted(() => ({
  heard: undefined as undefined | ((event: { onset: true } | { final: boolean; text: string }) => void),
  sent: [] as Record<string, unknown>[],
  onStop: undefined as undefined | (() => void),
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  ipcMain: { handle: () => undefined },
  systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: async () => true },
}))
vi.mock('../src/main/desktop-host.js', () => ({
  DesktopHost: class {
    closed = false
    constructor(_revoked: unknown, heard: typeof fake.heard) { fake.heard = heard }
    async request(method: string, args: Record<string, unknown>) {
      fake.sent.push({ method, ...args })
      if (args['do'] === 'stop') fake.onStop?.()
      return { listening: args['do'] === 'start' }
    }
  },
}))
import { speechInput } from '../src/main/speech.js'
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
