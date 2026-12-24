import { expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../src', import.meta.url))
const sources = (readdirSync(root, { recursive: true }) as string[]).filter(name => /\.tsx?$/.test(name))
const read = (name: string): string => readFileSync(join(root, name), 'utf8')

it('opens no native file picker from the pill or from anywhere else in the app', () => {
  expect(sources.length).toBeGreaterThan(100)
  expect(sources.filter(name => /showOpenDialog|showSaveDialog/.test(read(name)))).toEqual([])
})

it('gives the pill no way to attach a file: its only send takes the words', () => {
  const pill = read('renderer/src/views/VoicePill.tsx')
  expect(pill).not.toMatch(/type="file"|attach|dataTransfer/i)
  expect(read('preload/index.ts')).toContain("voiceSay: text => ipcRenderer.invoke('pill:say', text)")
  expect(sources.filter(name => /quick:files|pickQuickFiles/.test(read(name)))).toEqual([])
})
