import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const WINDOW = /listWindow\(|roomWindow\(|firstWindow\(|seededRoom\(/
const early = (text: string): boolean => {
  const after = text.slice(Math.max(0, text.indexOf('electron.launch(')))
  const handler = after.indexOf('ipcMain.'), shown = after.search(WINDOW)
  return handler >= 0 && (shown < 0 || handler < shown)
}

test('a spec swaps a main-process handler only after the first window, when the app has registered its own', () => {
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.ts') && early(readFileSync(new URL(name, dir), 'utf8')))).toEqual([])
})

test('the rule reads a spec in the order it runs', () => {
  const swap = "await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('parcel:list') })"
  expect(early(`const app = await electron.launch({})\n${swap}\nawait listWindow(app)`)).toBe(true)
  expect(early(`const app = await electron.launch({})\nawait listWindow(app)\n${swap}`)).toBe(false)
})
