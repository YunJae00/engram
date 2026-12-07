import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import { test } from 'node:test'

const root = join(import.meta.dirname, '..')
const knip = JSON.parse(readFileSync(join(root, 'knip.json'), 'utf8'))
const pages = execFileSync('git', ['ls-files', '*.html'], { cwd: root, encoding: 'utf8' }).split('\n').filter(file => file.includes('/src/'))

const owner = file => Object.keys(knip.workspaces).filter(dir => dir === '.' || file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0]

test('every script an HTML page loads is a knip entry itself, so the graph is the same on every OS', () => {
  assert.ok(pages.length > 0)
  for (const page of pages) {
    const dir = owner(page)
    const entries = knip.workspaces[dir].entry
    assert.ok(!entries.some(entry => entry.replace(/!$/, '').endsWith('.html')), `${dir}: list the page's script, not the page`)
    for (const [, src] of readFileSync(join(root, page), 'utf8').matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
      const script = posix.join(posix.dirname(page), src)
      const entry = relative(dir === '.' ? root : join(root, dir), join(root, script)).split('\\').join('/')
      assert.ok(entries.includes(`${entry}!`), `${page} loads ${src}: add "${entry}!" to knip.json ${dir} entry`)
    }
  }
})
