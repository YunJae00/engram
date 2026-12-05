import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const LIST = 'scripts/product-names.json'
const KEEP = [LIST, 'scripts/repo-scan.test.mjs']

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const capital = word => word[0].toUpperCase() + word.slice(1)

export function wordMap(renames) {
  const exact = Object.entries(renames).filter(([from]) => from !== from.toLowerCase())
  const names = Object.entries(renames).filter(([from]) => from === from.toLowerCase())
  return [...exact, ...names.flatMap(([from, to]) => [[from.toUpperCase(), to.toUpperCase()], [capital(from), capital(to)], [from, to]])]
}

export const renamed = (text, map) => map.reduce((out, [from, to]) => out.split(from).join(to), text)

function run() {
  const list = JSON.parse(readFileSync(join(root, LIST), 'utf8'))
  const names = Object.keys(list.renames).filter(name => name === name.toLowerCase())
  const map = wordMap(list.renames)
  const tracked = git('ls-files', '-z').split('\0').filter(path => path && !KEEP.includes(path) && existsSync(join(root, path)))
  for (const path of tracked) {
    const bytes = readFileSync(join(root, path))
    if (bytes.includes(0)) continue
    const text = bytes.toString('utf8')
    const next = renamed(text, map)
    if (next !== text) writeFileSync(join(root, path), next)
  }
  for (const path of tracked) {
    const to = renamed(path, map)
    if (to === path) continue
    if (existsSync(join(root, to))) throw new Error(`${path} would replace ${to}`)
    git('mv', path, to)
  }
  const left = git('ls-files', '-z').split('\0').filter(path => path && !KEEP.includes(path)).filter(path => {
    const bytes = existsSync(join(root, path)) ? readFileSync(join(root, path)) : Buffer.alloc(0)
    const text = `${path}\n${bytes.includes(0) ? '' : bytes.toString('utf8')}`.toLowerCase()
    return names.some(name => text.includes(name))
  })
  if (left.length) throw new Error(`still named after the old words:\n${left.join('\n')}`)
  const pinned = Object.fromEntries(Object.entries(list.pinned).filter(([name]) => !names.includes(name)))
  writeFileSync(join(root, LIST), `${JSON.stringify({ ...list, hard: [...list.hard, ...names.filter(name => !list.hard.includes(name))], pinned }, null, 2)}\n`)
  execFileSync('node', ['scripts/prompt-scan.mjs', '--write'], { cwd: root, stdio: 'inherit' })
  execFileSync('npx', ['vitest', 'run', '--project', 'unit', 'apps/desktop/test/prompt-inventory.test.ts', 'apps/desktop/test/prompt-budget.test.ts'], { cwd: root, stdio: 'inherit', env: { ...process.env, UPDATE_INVENTORY: '1', UPDATE_BUDGET: '1' } })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) run()
