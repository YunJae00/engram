import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const walk = (dir: string, ext: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name), ext) : entry.name.endsWith(ext) ? [join(dir, entry.name)] : [])
const read = (path: string) => readFileSync(path, 'utf8')

const catalog = (files: string[]) => Object.fromEntries(files.flatMap(file => [...read(file).matchAll(/'([\w.]+)':\s*'([^']*)'/g)].map(m => [m[1], m[2]])))
const i18n = join(desktop, 'src/renderer/src')
const en = catalog([join(i18n, 'i18n.ts')])
const ko = catalog(readdirSync(i18n).filter(name => /^i18n-ko-\d+\.ts$/.test(name)).map(name => join(i18n, name)))

function menus(): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const file of walk(join(desktop, 'src/renderer'), '.tsx')) {
    const lines = read(file).split('\n')
    lines.forEach((line, at) => {
      const id = /role="menu"[^>]*data-testid="([^"]+)"/.exec(line)?.[1]
      if (!id) return
      const keys: string[] = []
      for (const next of lines.slice(at + 1)) {
        if (!next.includes('role="menuitem"')) break
        keys.push(/\{t\('([\w.]+)'\)\}/.exec(next)?.[1] ?? '')
      }
      found.set(id, keys)
    })
  }
  return found
}

it('every e2e assertion on a menu\'s items matches the items that menu renders', () => {
  const known = menus()
  expect(known.get('list-plus-menu')).toEqual(['list.newBot', 'list.newGroup', 'list.addFriend'])
  const wrong: string[] = []
  let checked = 0
  for (const file of walk(join(desktop, 'e2e'), '.spec.ts')) {
    let menu: string | undefined
    read(file).split('\n').forEach((line, at) => {
      for (const id of known.keys()) if (line.includes(`'${id}'`)) menu = id
      const count = /getByRole\('menuitem'\)\)\.toHaveCount\((\d+)\)/.exec(line)?.[1]
      const text = /getByRole\('menuitem'\)\)\.toHaveText\(\[([^\]]*)\]\)/.exec(line)?.[1]
      if (count === undefined && text === undefined) return
      const where = `${relative(desktop, file)}:${at + 1}`
      const keys = menu && known.get(menu)
      if (!keys) { wrong.push(`${where} names no known menu`); return }
      checked++
      if (count !== undefined && Number(count) !== keys.length) wrong.push(`${where} expects ${count} items, ${menu} has ${keys.length}`)
      if (text !== undefined) {
        const labels = [...text.matchAll(/'([^']*)'/g)].map(m => m[1])
        const words = (table: Record<string, string>) => keys.map(key => table[key])
        if (!keys.every(Boolean) ? labels.length !== keys.length : ![words(en), words(ko)].some(want => JSON.stringify(want) === JSON.stringify(labels))) wrong.push(`${where} expects ${JSON.stringify(labels)}, ${menu} has ${JSON.stringify(words(en))}`)
      }
    })
  }
  expect(checked).toBeGreaterThan(5)
  expect(wrong).toEqual([])
})
