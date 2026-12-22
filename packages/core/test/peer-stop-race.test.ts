import { expect, test, vi } from 'vitest'
import { claimNext, dropRequests, openItems } from '../src/bot-inbox.js'
import { createBot, readBotTranscript } from '../src/bots.js'
import { sendPeer } from '../src/company-tools.js'
import { createTask, updateTask } from '../src/delegated-tasks.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const gate = vi.hoisted(() => ({ reached: (): void => undefined, open: Promise.resolve() }))
vi.mock('../src/json-file.js', async importOriginal => {
  const real = await importOriginal<typeof import('../src/json-file.js')>()
  return { ...real, writeJsonFile: async (...args: Parameters<typeof real.writeJsonFile>) => { if (args[0].includes('.kept')) { gate.reached(); await gate.open } return real.writeJsonFile(...args) } }
})

const desk = async () => {
  const paths = await initVault(await tmpVaultRoot('peer-stop-race'), { git: false })
  const from = await createBot(paths, { name: '보리' }), to = await createBot(paths, { name: '수수' })
  const task = await createTask(paths, '장터 준비', from.id)
  return { paths, to, task, send: () => sendPeer(paths, { task, part: { id: 'm1', brief: '천막 빌릴 곳' }, from: { id: from.id, name: from.name }, to: { id: to.id, name: to.name } }) }
}

test('a stop that lands while the very first request of a bot is being written still drops it, so the bot never starts on it', async () => {
  const o = await desk()
  let release = (): void => undefined
  gate.open = new Promise<void>(go => { release = go })
  const writing = new Promise<void>(go => { gate.reached = go })
  const sending = o.send()
  await writing
  await updateTask(o.paths, o.task.id, task => { task.state = 'stopped' })
  const dropping = dropRequests(o.paths, [o.task.id])
  await new Promise(go => setImmediate(go))
  release()
  const [, out] = await Promise.all([sending, dropping])
  expect(out.dropped).toHaveLength(1)
  expect(await openItems(o.paths)).toEqual([])
  expect(await claimNext(o.paths, o.to.id)).toBeUndefined()
})

test('a request sent after its job was stopped is refused where it is written, whoever sends it, and leaves nothing behind', async () => {
  const o = await desk()
  await updateTask(o.paths, o.task.id, task => { task.state = 'stopped' })
  await dropRequests(o.paths, [o.task.id])
  expect(await o.send()).toEqual({ ok: false, reason: 'target-gone' })
  expect(await openItems(o.paths)).toEqual([])
  expect(await readBotTranscript(o.paths, o.to.id)).toEqual([])
})
