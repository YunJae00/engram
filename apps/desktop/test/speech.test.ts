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
import { spoken } from '../src/renderer/src/lib/spoken.js'
import { stopAsked } from '../src/main/locale/stop-words.js'
import type { EngramEvent } from '../src/shared/types.js'

it('a final the helper flushes while listening stops is still sent to the room, and nothing after the stop is', async () => {
  const events: EngramEvent[] = []
  const listen = speechInput(event => events.push(event))
  await listen('a', true)
  fake.onStop = () => fake.heard!({ final: true, text: '대구도 넣어 줘' })
  await listen(null, true)
  fake.onStop = undefined
  fake.heard!({ final: true, text: '늦게 온 말' })
  expect(fake.sent).toEqual([{ method: 'listen', do: 'start' }, { method: 'listen', do: 'stop' }])
  expect(events).toEqual([{ type: 'speech', room: 'a', final: true, text: '대구도 넣어 줘' }])
  expect(events.map(event => spoken(event, 'a'))).toEqual(['대구도 넣어 줘'])
})

it('the first voiced sound ends a live app run in that room before the final arrives', async () => {
  const order: string[] = []
  const listen = speechInput(event => order.push(`final:${spoken(event, 'b')}`))
  await listen('b', true)
  const run = new AbortController(), other = new AbortController()
  const bumped = personSpoke('bot-b', run.signal).then(() => order.push('bump'))
  void personSpoke('bot-c', other.signal).then(() => order.push('other room'))
  fake.heard!({ onset: true })
  await bumped
  fake.heard!({ final: true, text: '그냥 애플로 바꿔' })
  expect(order).toEqual(['bump', 'final:그냥 애플로 바꿔'])
  run.abort(); other.abort()
})

it('partials and empty finals never send, and a spoken stop word is the exact stop text', () => {
  expect(spoken({ type: 'speech', room: 'a', final: false, text: '멈' }, 'a')).toBe('')
  expect(spoken({ type: 'speech', room: 'a', final: true, text: '  ' }, 'a')).toBe('')
  expect(spoken({ type: 'speech', room: 'b', final: true, text: '안녕' }, 'a')).toBe('')
  const said = spoken({ type: 'speech', room: 'a', final: true, text: ' 멈춰. ' }, 'a')
  expect(said).toBe('멈춰.')
  expect(stopAsked(said)).toBe(true)
})
