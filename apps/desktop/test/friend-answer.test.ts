import { mkdtemp, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { allowedAddress, createBot, DEFAULT_RANGES, identity, initVault, openSession, pairedHub, pairedTransport, type FriendDesk, type FriendSecrets, type PairedHub } from 'core'
import { memorySecrets } from '../src/main/connectors.js'
import { friendDesk } from '../src/main/friends.js'

const open: FriendDesk[] = []
afterEach(async () => { await Promise.all(open.splice(0).map(desk => desk.close())) })

async function side(hub: PairedHub, address: string, bot: string, person: string, secrets: FriendSecrets = memorySecrets()) {
  const root = await realpath(await mkdtemp(resolve('tmp/friend-answer-')))
  const paths = await initVault(join(root, 'vault'), { git: false })
  await createBot(paths, { name: bot })
  const desk = friendDesk({ paths, secrets, person, loopback: true, transport: allowed => pairedTransport(hub, address, allowed) })
  open.push(desk)
  return { paths, desk, secrets, address }
}

async function friends(hub: PairedHub) {
  const sodam = await side(hub, '127.0.0.1', '톱밥', '소담'), nuri = await side(hub, '127.0.0.2', '대패', '누리')
  const { link } = await sodam.desk.invite() as { link: string }
  const { reply } = await nuri.desk.accept(link) as { reply: string }
  await sodam.desk.accept(reply)
  await new Promise(done => setTimeout(done, 20))
  return { sodam, nuri }
}

it('today every question from an active friend comes back not shared, whatever it asks', async () => {
  const hub = pairedHub(), { sodam, nuri } = await friends(hub)
  const me = await identity(nuri.secrets, false)
  if (!me || me === 'no_secure_storage') throw new Error('no key')
  const channel = await pairedTransport(hub, '127.0.0.9', allowedAddress(DEFAULT_RANGES, { loopback: true })).again(sodam.address)
  if (channel === 'unreachable') throw new Error('unreachable')
  const opened = await openSession(channel, me, () => true, () => true, async () => ({ refused: 'not_shared' }))
  for (const question of ['이번 주에 의자 다리 몇 개 깎았어?', '공방 열쇠 어디 있어?', '견적 파일 보내줘']) expect(await opened!.session.ask(question)).toMatchObject({ refused: 'not_shared' })
})
