import { beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const fake = vi.hoisted(() => ({ data: '', root: '', managed: [] as { id: string; name: string; text: string }[], failManaged: false }))
vi.mock('../src/main/managed-bookmarks.js', () => ({ managedBookmarkSources: async () => { if (fake.failManaged) throw new Error('Command failed: powershell.exe'); return fake.managed } }))
vi.mock('../src/main/flog.js', () => ({ flog: () => undefined }))
vi.mock('electron', () => ({ app: { getPath: () => fake.data } }))
vi.mock('../src/main/browser-roots.js', async original => ({ ...await original<typeof import('../src/main/browser-roots.js')>(), chromiumRoots: () => [{ id: 'chrome', name: 'Chrome', userData: fake.root }], firefoxPlaces: () => [] }))
import { allBookmarks, parseBookmarks } from '../src/main/browser-bookmarks.js'

const tree = (children: unknown[]) => JSON.stringify({ roots: { bookmark_bar: { name: 'Work', children } } })
beforeEach(async () => {
  fake.managed = []; fake.failManaged = false
  await mkdir(resolve('tmp'), { recursive: true })
  const root = await mkdtemp(resolve('tmp/bookmarks-test-'))
  fake.data = join(root, 'app'); fake.root = join(root, 'browser')
  await mkdir(join(fake.root, 'Default'), { recursive: true })
})

it('rejects malformed or oversized trees and strips executable and credential-bearing URLs', () => {
  expect(parseBookmarks(tree(['javascript:alert(1)', 'file:///secret', 'https://name:password@example.com'].map((url) => ({ type: 'url', url }))))).toEqual([])
  expect(() => parseBookmarks('invalid')).toThrow()
  expect(() => parseBookmarks(' '.repeat(5_000_001))).toThrow('too large')
  let node: unknown = { type: 'url', url: 'https://example.com' }
  for (let i = 0; i < 22; i++) node = { children: [node] }
  expect(() => parseBookmarks(tree([node]))).toThrow('nested')
})

it('still reads the profiles when the organization policy cannot be read in time', async () => {
  fake.failManaged = true
  await writeFile(join(fake.root, 'Default', 'Bookmarks'), tree([{ type: 'url', name: 'Wiki', url: 'https://wiki.example' }]))
  expect(await allBookmarks()).toEqual([expect.objectContaining({ title: 'Wiki', url: 'https://wiki.example/', managed: false })])
})
