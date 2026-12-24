import { expect, it, vi } from 'vitest'
import { changeRooms, newRoom, readBotTranscript } from 'core'
vi.mock('../src/main/desktop-host.js', () => ({ DesktopHost: class {} }))
import { peerDesk, said } from './peer-desk.js'
import { roomTalk } from '../src/main/room-talk.js'
import { registerAsideIpc } from '../src/main/aside-ipc.js'
import { personSays } from '../src/main/speech.js'
import { stopper } from '../src/main/turn-stop.js'
import { botChannel, roomOfChannel } from '../src/shared/place.js'
import { fakeClockEach } from './helpers/fake-clock.js'

fakeClockEach()

async function busyGroup() {
  const aborted: string[] = []
  let started = (): void => undefined
  const speaking = new Promise<void>(resolve => { started = resolve })
  const desk = await peerDesk(['보람', '시온'], async step => {
    if (!step.extra?.room) return said(`${step.bot}: 제 방 일이에요.`)
    started()
    await new Promise<never>((_, reject) => step.stopped.addEventListener('abort', () => { aborted.push(step.bot); reject(new Error('aborted')) }, { once: true }))
    return undefined
  })
  const made = await changeRooms(desk.paths, (rooms, bots) => { const one = newRoom([desk.bots['보람']!.id, desk.bots['시온']!.id], bots); rooms.push(one); return one })
  if (!made.ok) throw new Error(made.reason)
  const group = made.value.id
  const { talk, heardBy } = roomTalk({ paths: desk.paths, accept: (request, kind, options) => desk.tasks.accept(request, kind, options), speaking: room => desk.tasks.floor.speaking(room), broadcast: () => undefined, busy: botId => !!desk.tasks.doing(botId), stop: async room => { await desk.tasks.stopChannel(botChannel(room)) } })
  desk.rooms.heardBy = heardBy
  const busy = (channel: string): boolean => desk.tasks.activeChannels().includes(channel) || desk.tasks.inRoom(roomOfChannel(channel) ?? '').length > 0
  const stop = stopper(desk.paths, { ends: () => [], channels: () => [], goal: () => undefined, abort: () => undefined, halt: channel => desk.tasks.stopChannel(channel) })
  const say = registerAsideIpc({
    paths: desk.paths,
    busy,
    reading: () => false,
    running: channel => desk.tasks.running(channel),
    accept: (request, aside) => desk.tasks.accept(request, 'user', { aside }),
    read: (botId, id) => desk.tasks.read(botId, id),
    talk: (channel, text, attachments, re) => talk(roomOfChannel(channel) ?? '', text, attachments, undefined, re),
    followUp: async () => false,
    stop,
  })
  const spoken = personSays({ friendRoom: () => false, friend: async () => undefined, busy, say: (channel, text) => say(channel, text), start: (room, text) => talk(room, text, []) })
  await talk(group, '@시온 긴 조사 좀 해줘')
  await speaking
  return { desk, group, aborted, busy, typed: (text: string) => say(botChannel(group), text), spoken: (text: string) => spoken(group, text) }
}

const ended = async (room: Awaited<ReturnType<typeof busyGroup>>) => {
  await room.desk.idle()
  expect(room.busy(botChannel(room.group))).toBe(false)
  expect(room.aborted).toEqual(['시온'])
  return (await readBotTranscript(room.desk.paths, room.group)).slice(-2).map(turn => [turn.role, turn.text])
}

it('a stop word spoken in a busy group room stops the member speaking there and leaves the same stop line as typing it', async () => {
  const typed = await busyGroup()
  expect(await typed.typed('그만해')).toMatchObject({ ok: true, action: 'stop' })
  const typedEnd = await ended(typed)
  const spoken = await busyGroup()
  await spoken.spoken('그만해')
  expect(await ended(spoken)).toEqual(typedEnd)
  expect(typedEnd).toEqual([['user', '그만해'], ['assistant', '멈췄어요.']])
})
