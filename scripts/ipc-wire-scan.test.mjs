import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ipcWireProblems } from './ipc-wire-scan.mjs'

const main = { path: 'apps/desktop/src/main/garden-ipc.ts', text: `ipcMain.handle('garden:water', async (_e, request) => request)\nipcMain.handle('garden:prune', async () => 1)\nipcMain.on('garden:audit', () => 1)` }
const preload = { path: 'apps/desktop/src/preload/index.ts', text: `const api = {\n  gardenWater: (request) => ipcRenderer.invoke('garden:water', request),\n  gardenPrune: () => ipcRenderer.invoke('garden:prune'),\n  gardenHarvest: () => ipcRenderer.invoke('garden:harvest'),\n}` }
const screens = { path: 'apps/desktop/src/renderer/src/Beds.tsx', text: `api.gardenWater({ bed: 'north', litres: 2 })\napi.gardenWater({ bed: 'south', litres: 1, plantId, zone })\napi.gardenHarvest()` }
const testFile = text => ({ path: 'apps/desktop/test/garden.test.ts', text })

test('a handler with no preload sender and a preload member no screen calls are both found', () => {
  const problems = ipcWireProblems([main, preload, screens])
  assert.ok(problems.some(one => one.startsWith('garden:audit: main handles it')))
  assert.ok(problems.some(one => one.startsWith('gardenPrune (garden:prune): preload exposes it')))
  assert.ok(problems.some(one => one.startsWith('gardenHarvest (garden:harvest): preload sends it and main does not handle it')))
})

test('a pinned unwired path passes, and a pin that is no longer unwired fails', () => {
  const problems = ipcWireProblems([main, preload, screens], ['garden:audit', 'gardenPrune', 'gardenWater'])
  assert.deepEqual(problems.filter(one => !one.includes('garden:harvest')), ['gardenWater: wired or gone now, delete it from scripts/ipc-unwired.json'])
})

test('a test driving an unwired channel fails even when the channel is pinned, whatever way it reaches the handler', () => {
  const drives = text => ipcWireProblems([main, preload, screens, testFile(text)], ['garden:audit', 'gardenPrune']).filter(one => one.includes('the test drives'))
  assert.deepEqual(drives(`const prune = host.handlers.get('garden:prune')!\nawait prune({})`), ['apps/desktop/test/garden.test.ts:1: the test drives garden:prune, which no screen calls', 'apps/desktop/test/garden.test.ts:2: the test drives garden:prune, which no screen calls'])
  assert.equal(drives(`const run = (name, ...args) => host.handlers.get(name)!({}, ...args)\nrun('garden:audit')`).length, 1)
  assert.equal(drives(`const audit = vi.mocked(ipcMain.on).mock.calls.find(([name]) => name === 'garden:audit')![1]`).length, 1)
  assert.deepEqual(drives(`ipcMain.removeHandler('garden:prune')\nipcMain.handle('garden:prune', () => 2)`), [])
})

test('a test that drove an unwired channel before is recorded per file and channel, a new file driving it fails, and the record goes when the drive does', () => {
  const pins = ['garden:audit', 'gardenPrune', 'apps/desktop/test/garden.test.ts garden:prune']
  const shears = { path: 'apps/desktop/test/shears.test.ts', text: `await host.handlers.get('garden:prune')!({})` }
  assert.deepEqual(ipcWireProblems([main, preload, screens, testFile(`await host.handlers.get('garden:prune')!({})`)], pins).filter(one => !one.includes('garden:harvest')), [])
  assert.deepEqual(ipcWireProblems([main, preload, screens, testFile(`await host.handlers.get('garden:prune')!({})`), shears], pins).filter(one => one.includes('the test drives')), ['apps/desktop/test/shears.test.ts:1: the test drives garden:prune, which no screen calls'])
  assert.deepEqual(ipcWireProblems([main, preload, screens, testFile(`expect(1).toBe(1)`)], pins).filter(one => one.includes('wired or gone')), ['apps/desktop/test/garden.test.ts garden:prune: wired or gone now, delete it from scripts/ipc-unwired.json'])
})

test('a test payload must match one screen call: an optional key without its partner key fails', () => {
  const run = payload => ipcWireProblems([main, preload, screens, testFile(`await host.handlers.get('garden:water')!({}, ${payload})`)], ['garden:audit', 'gardenPrune']).filter(one => one.includes('payload'))
  assert.deepEqual(run(`{ bed: 'east' }`), [])
  assert.deepEqual(run(`{ bed: 'east', plantId: 'p1', zone: 'z2' }`), [])
  assert.equal(run(`{ bed: 'east', plantId: 'p1' }`).length, 1)
  assert.equal(run(`{ bed: 'east', fertiliser: true }`).length, 1)
  const helper = payload => ipcWireProblems([main, preload, screens, testFile(`const run = (name, ...args) => host.handlers.get(name)!({}, ...args)\nrun('garden:water', ${payload})`)], ['garden:audit', 'gardenPrune']).filter(one => one.includes('payload'))
  assert.deepEqual(helper(`{ bed: 'east' }`), [])
  assert.equal(helper(`{ bed: 'east', plantId: 'p1' }`).length, 1)
})

test('a test payload for a channel whose preload reshapes its arguments fails, since no screen call can be matched to it', () => {
  const reshaped = { path: 'apps/desktop/src/preload/index.ts', text: `const api = {\n  gardenWater: (bed) => ipcRenderer.invoke('garden:water', { bed }),\n  gardenPrune: () => ipcRenderer.invoke('garden:prune'),\n}` }
  const problems = ipcWireProblems([main, reshaped, screens, testFile(`await host.handlers.get('garden:water')!({}, { bed: 'east' })`)], ['garden:audit', 'gardenPrune'])
  assert.equal(problems.filter(one => one.includes('payload')).length, 1)
})
