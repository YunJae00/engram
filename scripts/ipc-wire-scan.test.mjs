import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ipcWireProblems, unreadEventProblems } from './ipc-wire-scan.mjs'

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

test('a scenario script the harness runs counts as a caller, and a member only a test calls does not', () => {
  const scenario = { path: 'scripts/verify-scenarios/garden.mjs', text: `await page.evaluate(() => globalThis.engram.gardenPrune())` }
  const prune = files => ipcWireProblems(files).filter(one => one.startsWith('gardenPrune'))
  assert.deepEqual(prune([main, preload, screens, scenario]), [])
  assert.equal(prune([main, preload, screens, testFile(`await page.evaluate(() => window.engram.gardenPrune())`)]).length, 1)
})

test('a test driving an unwired channel fails, whatever way it reaches the handler', () => {
  const drives = text => ipcWireProblems([main, preload, screens, testFile(text)]).filter(one => one.includes('the test drives'))
  assert.deepEqual(drives(`const prune = host.handlers.get('garden:prune')!\nawait prune({})`), ['apps/desktop/test/garden.test.ts:1: the test drives garden:prune, which no screen calls', 'apps/desktop/test/garden.test.ts:2: the test drives garden:prune, which no screen calls'])
  assert.equal(drives(`const run = (name, ...args) => host.handlers.get(name)!({}, ...args)\nrun('garden:audit')`).length, 1)
  assert.equal(drives(`const audit = vi.mocked(ipcMain.on).mock.calls.find(([name]) => name === 'garden:audit')![1]`).length, 1)
  assert.deepEqual(drives(`ipcMain.removeHandler('garden:prune')\nipcMain.handle('garden:prune', () => 2)`), [])
})

test('a test payload must match one screen call: an optional key without its partner key fails', () => {
  const run = payload => ipcWireProblems([main, preload, screens, testFile(`await host.handlers.get('garden:water')!({}, ${payload})`)]).filter(one => one.includes('payload'))
  assert.deepEqual(run(`{ bed: 'east' }`), [])
  assert.deepEqual(run(`{ bed: 'east', plantId: 'p1', zone: 'z2' }`), [])
  assert.equal(run(`{ bed: 'east', plantId: 'p1' }`).length, 1)
  assert.equal(run(`{ bed: 'east', fertiliser: true }`).length, 1)
  const helper = payload => ipcWireProblems([main, preload, screens, testFile(`const run = (name, ...args) => host.handlers.get(name)!({}, ...args)\nrun('garden:water', ${payload})`)]).filter(one => one.includes('payload'))
  assert.deepEqual(helper(`{ bed: 'east' }`), [])
  assert.equal(helper(`{ bed: 'east', plantId: 'p1' }`).length, 1)
})

test('a test payload for a channel whose preload reshapes its arguments fails, since no screen call can be matched to it', () => {
  const reshaped = { path: 'apps/desktop/src/preload/index.ts', text: `const api = {\n  gardenWater: (bed) => ipcRenderer.invoke('garden:water', { bed }),\n  gardenPrune: () => ipcRenderer.invoke('garden:prune'),\n}` }
  const problems = ipcWireProblems([main, reshaped, screens, testFile(`await host.handlers.get('garden:water')!({}, { bed: 'east' })`)])
  assert.equal(problems.filter(one => one.includes('payload')).length, 1)
})
test('a packaged-app script that calls a preload method that does not exist fails', () => {
  const script = { path: 'apps/desktop/scripts/smoke-semantic.mjs', text: `await page.evaluate(() => globalThis.engram.semanticStatus())` }
  const problems = ipcWireProblems([main, preload, screens, script])
  assert.ok(problems.some(one => one.includes('calls engram.semanticStatus which the preload does not expose')))
  const ok = { path: 'apps/desktop/scripts/smoke-semantic.mjs', text: `await page.evaluate(() => globalThis.engram.gardenPrune())` }
  assert.equal(ipcWireProblems([main, preload, screens, ok]).filter(one => one.includes('which the preload does not expose')).length, 0)
})

test('an event main broadcasts must be read by a screen; the listed unread events may only shrink', () => {
  const kiln = { path: 'apps/desktop/src/main/kiln.ts', text: `broadcast({ type: 'kiln:fired', temp })\nhub.broadcast({ type: 'kiln:cooled' })\nbroadcast(event)` }
  const screen = text => ({ path: 'apps/desktop/src/renderer/src/Kiln.tsx', text })
  assert.deepEqual(unreadEventProblems([kiln], [screen(`if (event.type === 'kiln:fired') heat()`)], new Set()), ['kiln:cooled: main broadcasts it and no screen reads it'])
  assert.deepEqual(unreadEventProblems([kiln], [screen(`if (event.type === 'kiln:fired') heat()`)], new Set(['kiln:cooled'])), [])
  assert.deepEqual(unreadEventProblems([kiln], [screen(`event.type === 'kiln:fired' || event.type === 'kiln:cooled'`)], new Set(['kiln:cooled', 'kiln:glazed'])), ['kiln:cooled: listed as unread in ipc-wire-scan, remove it from the list', 'kiln:glazed: listed as unread in ipc-wire-scan, remove it from the list'])
})
