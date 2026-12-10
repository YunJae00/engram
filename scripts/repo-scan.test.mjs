import assert from 'node:assert/strict'
import { test } from 'node:test'
import { productNameProblems } from './repo-scan.mjs'

const list = { hard: ['grok', 'opendot', 'superdot'], pinned: { comet: { hits: 2, paths: 1 } } }
const scan = files => productNameProblems(files, list)

test('a hard name fails in a file name or in its text, in any case', () => {
  assert.deepEqual(scan([{ path: 'packages/core/test/fixtures/grokbar-run.json', text: '{}' }]), ['packages/core/test/fixtures/grokbar-run.json: the file name holds grok'])
  assert.deepEqual(scan([{ path: 'apps/desktop/test/a.test.ts', text: 'const a = 1\nconst name = \'Grok\'\n' }]), ['apps/desktop/test/a.test.ts:2: holds grok'])
  assert.deepEqual(scan([{ path: 'CHANGELOG.md', text: 'Looks like SuperDot now' }]), ['CHANGELOG.md:1: holds superdot'])
  assert.deepEqual(scan([{ path: 'docs/OpenDot-notes.md', text: '' }]), ['docs/OpenDot-notes.md: the file name holds opendot'])
  assert.deepEqual(scan([{ path: 'apps/desktop/src/main/answer.ts', text: 'const answer = 1' }]), [])
})

test('a pinned name passes at its counts and fails one over, for hits and for paths', () => {
  const at = [{ path: 'src/comet-view.tsx', text: 'Comet' }, { path: 'src/b.ts', text: 'comet' }]
  assert.deepEqual(scan(at), [])
  assert.deepEqual(scan([...at, { path: 'src/c.ts', text: 'a COMET' }]), ['comet: 3 hits, scripts/product-names.json allows 2'])
  assert.deepEqual(scan([...at, { path: 'src/comet.css', text: '' }]), ['comet: 2 paths, scripts/product-names.json allows 1'])
  assert.deepEqual(scan([{ path: 'src/b.ts', text: 'comet' }]), [])
})

test('only the list file and this test are exempt, the scan itself is not', () => {
  const planted = 'grok comet comet comet'
  assert.deepEqual(scan([{ path: 'scripts/product-names.json', text: planted }, { path: 'scripts/repo-scan.test.mjs', text: planted }]), [])
  assert.deepEqual(scan([{ path: 'scripts/repo-scan.mjs', text: planted }]), ['scripts/repo-scan.mjs:1: holds grok', 'comet: 3 hits, scripts/product-names.json allows 2'])
  assert.deepEqual(scan([{ path: 'scripts/sub/product-names.json', text: 'grok' }]), ['scripts/sub/product-names.json:1: holds grok'])
})

test('a pinned name counts in product source only: a test-class path adds no hits and no paths, a hard name there still fails', () => {
  const at = [{ path: 'src/comet-view.tsx', text: 'Comet' }, { path: 'src/b.ts', text: 'comet' }]
  const tests = ['apps/web/test/comet-a.ts', 'lib/tests/comet.ts', 'site/e2e/comet-flow.ts', 'pkg/__tests__/comet.ts', 'pkg/fixtures/comet.json', 'src/comet-view.test.tsx', 'src/comet.spec.js']
  assert.deepEqual(scan([...at, ...tests.map(path => ({ path, text: 'comet comet' }))]), [])
  assert.deepEqual(scan([...at, { path: 'src/testing/comet-tool.ts', text: 'comet' }]), ['comet: 3 hits, scripts/product-names.json allows 2', 'comet: 2 paths, scripts/product-names.json allows 1'])
  assert.deepEqual(scan([...at, { path: 'src/latest/fixtures.ts', text: 'comet' }]), ['comet: 3 hits, scripts/product-names.json allows 2'])
  assert.deepEqual(scan([{ path: 'pkg/__tests__/b.spec.ts', text: 'superdot' }]), ['pkg/__tests__/b.spec.ts:1: holds superdot'])
})

test('a retired name fails as a whole word in any case, in text or a file name, and never inside a longer word', () => {
  const retire = files => productNameProblems(files, { hard: [], pinned: {}, retired: ['sky', '별똥별'] })
  assert.deepEqual(retire([{ path: 'README.md', text: 'intro\nOpen the Sky tab' }]), ['README.md:2: holds the retired name sky'])
  assert.deepEqual(retire([{ path: 'src/views/sky-map.tsx', text: '' }]), ['src/views/sky-map.tsx: the file name holds the retired name sky'])
  assert.deepEqual(retire([{ path: 'src/a.ts', text: 'const SKY_LIMIT = 4' }]), ['src/a.ts:1: holds the retired name sky'])
  assert.deepEqual(retire([{ path: 'e2e/a.spec.ts', text: "'별똥별 아이콘'" }]), ['e2e/a.spec.ts:1: holds the retired name 별똥별'])
  assert.deepEqual(retire([{ path: 'docs/a.md', text: 'a risky whisky skyline' }]), [])
})
