import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { releasePaths, smokeState, unmergedReleaseWork } from './release.mjs'

const job = (name, status, conclusion = null) => ({ name, status, conclusion })

describe('release smoke result', () => {
  it('reads only the smoke job of the Release run', () => {
    const jobs = [job('build (macos-26-intel, macos)', 'completed', 'failure'), job('smoke / desktop smoke (macOS)', 'completed', 'success')]
    expect(smokeState(jobs)).toEqual({ state: 'passed', jobs: ['smoke / desktop smoke (macOS): success'] })
  })

  it('waits while the smoke job runs and fails on any other conclusion', () => {
    expect(smokeState([job('smoke / desktop smoke (macOS)', 'in_progress')]).state).toBe('pending')
    expect(smokeState([job('smoke / desktop smoke (macOS)', 'completed', 'failure')]).state).toBe('failed')
    expect(smokeState([job('smoke / desktop smoke (macOS)', 'completed', 'cancelled')]).state).toBe('failed')
  })

  it('reports a run without a smoke job as missing', () => {
    expect(smokeState([job('publish', 'completed', 'success')]).state).toBe('missing')
    expect(smokeState(undefined).state).toBe('missing')
  })
})

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()

describe('unmerged release work', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-guard-'))
  const origin = join(root, 'origin.git')
  const next = join(root, 'next')
  const smoke = join(root, 'smoke')

  const write = (dir, file, text) => {
    mkdirSync(join(dir, file.split('/').slice(0, -1).join('/')), { recursive: true })
    writeFileSync(join(dir, file), text)
  }

  beforeAll(() => {
    execFileSync('git', ['init', '--bare', origin])
    git(root, 'clone', origin, next)
    git(next, 'config', 'user.email', 't@t')
    git(next, 'config', 'user.name', 't')
    write(next, 'scripts/verify-scenarios/list-profile.mjs', 'old\n')
    write(next, 'scripts/verify-scenarios/unused.mjs', 'old\n')
    write(next, '.github/workflows/smoke.yml', '      SCENARIOS: list-profile\n')
    write(next, 'README', 'x\n')
    git(next, 'add', '.')
    git(next, 'commit', '-m', 'base')
    git(next, 'tag', 'v0.8.147')
    git(next, 'branch', '-M', 'next')
    git(next, 'push', '-u', 'origin', 'next', 'v0.8.147')
    git(root, 'clone', '-b', 'next', origin, smoke)
    git(smoke, 'config', 'user.email', 't@t')
    git(smoke, 'config', 'user.name', 't')
    write(smoke, 'scripts/verify-scenarios/list-profile.mjs', 'new\n')
    git(smoke, 'checkout', '-b', 'factory/eo52-smoke')
    git(smoke, 'add', '.')
    git(smoke, 'commit', '-m', 'smoke fix')
    git(smoke, 'push', '-u', 'origin', 'factory/eo52-smoke')
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('blocks a tag when a factory branch still has different release-path work', async () => {
    git(next, 'fetch', 'origin')
    const left = await unmergedReleaseWork(next, { remote: 'origin', since: 'v0.8.147' })
    expect(left).toEqual([{ branch: 'factory/eo52-smoke', files: ['scripts/verify-scenarios/list-profile.mjs'] }])
  })

  it('allows the tag once that work is on next, even if the branch still exists', async () => {
    git(next, 'merge', '--no-edit', 'origin/factory/eo52-smoke')
    const left = await unmergedReleaseWork(next, { remote: 'origin', since: 'v0.8.147' })
    expect(left).toEqual([])
  })
})

const REPO = join(import.meta.dirname, '../..')

function bracedValue(text, start) {
  let depth = 0
  for (let at = start; at < text.length; at++) {
    if (text[at] === '{') depth++
    else if (text[at] === '}' && --depth === 0) return text.slice(start + 1, at)
  }
  return ''
}

function rendererTestIds() {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => one.isDirectory() ? walk(join(dir, one.name)) : [join(dir, one.name)])
  const exact = new Set()
  const shaped = []
  for (const file of walk(join(REPO, 'apps/desktop/src/renderer')).filter(name => name.endsWith('.tsx'))) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/(?:data-testid|testId)=(?:"([^"]+)"|\{)/g)) {
      if (match[1]) { exact.add(match[1]); continue }
      const value = bracedValue(text, match.index + match[0].length - 1)
      for (const literal of value.matchAll(/'([^']+)'|"([^"]+)"/g)) exact.add(literal[1] ?? literal[2])
      for (const template of value.matchAll(/`([^`]+)`/g)) shaped.push(new RegExp(`^${template[1].split(/\$\{[^}]*\}/).map(part => part.replace(/[.*+?^()|[\]\\]/g, '\\$&')).join('.+')}$`))
    }
  }
  return id => exact.has(id) || shaped.some(shape => shape.test(id))
}

describe('release-path scripts and the renderer', () => {
  it('every test id a release-path script waits for is one the renderer still draws', () => {
    const exists = rendererTestIds()
    const missing = releasePaths(REPO).filter(file => file.endsWith('.mjs')).flatMap(file => {
      const text = readFileSync(join(REPO, file), 'utf8')
      return [...text.matchAll(/getByTestId\(\s*['"]([^'"]+)['"]/g)].map(match => match[1]).filter(id => !exists(id)).map(id => `${file}: ${id}`)
    })
    expect(missing).toEqual([])
  })

  it('a removed screen id is caught and a composed id is found', () => {
    const exists = rendererTestIds()
    expect(exists('shell')).toBe(false)
    expect(exists('list-window')).toBe(true)
    expect(exists('bots-input-send')).toBe(true)
    expect(exists('list-row-bot-1')).toBe(true)
  })
})
