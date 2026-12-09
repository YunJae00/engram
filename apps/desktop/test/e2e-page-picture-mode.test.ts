import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test('a spec that sends a page picture as events and waits for it to paint runs where pictures come from events', () => {
  const dir = new URL('../e2e/', import.meta.url)
  const unpinned = readdirSync(dir).filter(name => name.endsWith('.spec.ts')).filter(name => {
    const text = readFileSync(new URL(name, dir), 'utf8')
    return text.includes("type: 'agent:live'") && text.includes('data-painted')
      && !text.includes("ENGRAM_BROWSER_EXTERNAL: '1'") && !text.includes("ipcMain.handle('native:enabled', () => false)")
  })
  expect(unpinned).toEqual([])
})
