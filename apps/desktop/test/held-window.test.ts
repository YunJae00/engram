import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { heldWindow, heldWindows } from '../src/main/held-window.js'
import { repoName } from './helpers/repo.js'

const MAIN = fileURLToPath(new URL('../src/main/', import.meta.url))
const WINDOW = /\b(?:BrowserWindow|BaseWindow|WebContents|WebContentsView|BrowserView)\b/
const DECLARED = /^(?:export )?(?:let|var|const) \w+(?:\s*:\s*([^=]+))?\s*(?:=\s*(.*))?$/
const BOUND = /^(?:heldWindows?<|new Weak(?:Map|Set)<)/

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.ts') && entry.name !== 'held-window.ts' ? [join(dir, entry.name)] : [])

function unboundWindows(files: Record<string, string>): string[] {
  return Object.entries(files).flatMap(([file, text]) => {
    const holders = new Set([...text.matchAll(/^(?:export )?(?:interface|type) (\w+)[^\n]*[{;]\s*\w+\??:\s*[^;\n(]*\b(?:BrowserWindow|BaseWindow|WebContents|WebContentsView|BrowserView)\b/gm)].map(match => match[1]))
    const holds = (part = '') => WINDOW.test(part) || [...holders].some(name => new RegExp(`\\b${name}\\b`).test(part))
    return text.split('\n').flatMap((line, at) => {
      const found = DECLARED.exec(line)
      if (!found) return []
      const [, type, init = ''] = found
      const value = init.trim()
      if (BOUND.test(value) || /^(?:async\s*)?\(|^\w+\s*=>/.test(value)) return []
      return holds(type) || /^(?:new \w+|\[)/.test(value) && holds(value) ? [`${file}:${at + 1}`] : []
    })
  })
}

const live = () => Object.fromEntries(sources(MAIN).map(file => [repoName(file), readFileSync(file, 'utf8')]))

describe('every window a main-process module holds is bound to its close', () => {
  it('no module keeps a window, its page or a view outside the shared binder', () => {
    expect(unboundWindows(live())).toEqual([])
  })

  it('a planted held window is caught in every shape, and bound or weak ones are not', () => {
    expect(unboundWindows({
      'a.ts': 'let owner: BrowserWindow | null = null',
      'b.ts': 'const rooms = new Map<string, BrowserWindow>()',
      'c.ts': 'interface Glow { win: BrowserWindow; at: number }\nlet glows: Glow[] = []',
      'd.ts': 'let page: WebContents | undefined, count = 0',
      'e.ts': 'const views = new Set<WebContentsView>()',
      'f.ts': 'const owner = heldWindow<BrowserWindow>()\nconst seen = new WeakSet<BrowserWindow>()\nconst handle = (win: BrowserWindow): string => win.id\ninterface Shell { make(): BrowserWindow; load(win: BrowserWindow): void }\nlet shell: Shell | undefined',
    })).toEqual(['a.ts:1', 'b.ts:1', 'c.ts:2', 'd.ts:1', 'e.ts:1'])
  })
})

function fakeWindow() {
  let destroyed = false
  const win = new EventEmitter()
  return Object.assign(win, { isDestroyed: () => destroyed, close: () => { destroyed = true; win.emit('closed') } })
}

describe('the shared window binder', () => {
  it('drops a held window when it closes and tells the holder once', () => {
    const closed: unknown[] = []
    const slot = heldWindow<ReturnType<typeof fakeWindow>>(win => closed.push(win))
    const first = fakeWindow(), second = fakeWindow()
    slot.set(first)
    slot.set(second)
    first.close()
    expect(slot.get()).toBe(second)
    expect(closed).toEqual([])
    second.close()
    expect(slot.get()).toBeUndefined()
    expect(closed).toEqual([second])
  })

  it('keeps only live windows in a registry and reports each close with its key', () => {
    const closed: string[] = []
    const rooms = heldWindows<string, ReturnType<typeof fakeWindow>>(room => closed.push(room))
    const a = fakeWindow(), b = fakeWindow()
    rooms.set('a', a)
    rooms.set('b', b)
    a.close()
    expect(rooms.get('a')).toBeUndefined()
    expect(rooms.entries()).toEqual([['b', b]])
    expect(closed).toEqual(['a'])
    rooms.delete('b')
    b.close()
    expect(rooms.values()).toEqual([])
    expect(closed).toEqual(['a'])
  })
})
