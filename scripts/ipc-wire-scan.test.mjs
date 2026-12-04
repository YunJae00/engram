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

test('a test driving an unwired channel directly fails, through an alias too', () => {
  const problems = ipcWireProblems([main, preload, screens, testFile(`const prune = host.handlers.get('garden:prune')!\nawait prune({})`)], ['garden:audit'])
  assert.ok(problems.some(one => one === 'apps/desktop/test/garden.test.ts:2: the test drives garden:prune, which no screen calls'))
})

test('a test payload must match one screen call: an optional key without its partner key fails', () => {
  const run = payload => ipcWireProblems([main, preload, screens, testFile(`await host.handlers.get('garden:water')!({}, ${payload})`)], ['garden:audit', 'gardenPrune']).filter(one => one.includes('payload'))
  assert.deepEqual(run(`{ bed: 'east' }`), [])
  assert.deepEqual(run(`{ bed: 'east', plantId: 'p1', zone: 'z2' }`), [])
  assert.equal(run(`{ bed: 'east', plantId: 'p1' }`).length, 1)
  assert.equal(run(`{ bed: 'east', fertiliser: true }`).length, 1)
})
