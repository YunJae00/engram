import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { afterAll, describe, expect, it, vi } from 'vitest'

const repo = join(__dirname, '..', '..', '..')
const manifests = ['package.json', 'apps/desktop/package.json', 'packages/core/package.json']
const roots = ['apps/desktop/src', 'apps/desktop/native', 'packages/core/src', 'packages/core/bin']

function installedNames(): Set<string> {
  const names = new Set<string>()
  for (const file of manifests) {
    const manifest = JSON.parse(readFileSync(join(repo, file), 'utf8')) as Record<string, Record<string, string> | undefined>
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) for (const name of Object.keys(manifest[field] ?? {})) names.add(name)
  }
  return names
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(m?[jt]sx?|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : []
  })
}

function specifierPosition(node: ts.Node): boolean {
  const parent = node.parent
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent) || ts.isLiteralTypeNode(parent)) return true
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) return false
  const callee = parent.expression
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true
  if (ts.isIdentifier(callee)) return callee.text === 'require'
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'resolve' && !(ts.isIdentifier(callee.expression) && callee.expression.text === 'path')
}

function lookupsByName(file: string, text: string, names: Set<string>): string[] {
  const found: string[] = []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      const value = node.text
      const where = `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
      const named = [...names].some((name) => (name.startsWith('@') && value === name) || value.startsWith(`${name}/`))
      if (named && !specifierPosition(ts.isTemplateHead(node) ? node.parent : node)) found.push(`${where} names ${value} outside module resolution`)
      if (value.split(/[\\/]/).includes('node_modules') && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node as ts.Expression)) found.push(`${where} builds a node_modules path`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('installed packages are found through module resolution', () => {
  const names = installedNames()

  it('no product source finds an installed package by its name or a node_modules path', () => {
    const found = roots.flatMap((root) => sources(join(repo, root)).flatMap((file) => lookupsByName(relative(repo, file), readFileSync(file, 'utf8'), names)))
    expect(found).toEqual([])
  })

  it('flags a lookup that walks folders for a package name and passes one that resolves it', () => {
    const walked = "const root = join(here, 'node_modules', 'left-pad')\nconst other = existsSync(join(base, 'left-pad/lib'))\nconst scoped = find('@acme/kit')\nconst plain = run('left-pad')"
    const resolved = "import pad from 'left-pad'\nconst main = createRequire(import.meta.url).resolve('left-pad/package.json')\nconst late = await import('left-pad')"
    expect(lookupsByName('walked.ts', walked, new Set(['left-pad', '@acme/kit']))).toEqual([
      'walked.ts:1 builds a node_modules path',
      'walked.ts:2 names left-pad/lib outside module resolution',
      'walked.ts:3 names @acme/kit outside module resolution',
    ])
    expect(lookupsByName('resolved.ts', resolved, new Set(['left-pad', '@acme/kit']))).toEqual([])
  })
})

describe('the codex runtime in a packaged layout', () => {
  const key = `${process.platform}-${process.arch}`
  const app = mkdtempSync(join(tmpdir(), 'codex-layout-'))
  afterAll(() => rmSync(app, { recursive: true, force: true }))

  it('resolves the platform binary from flat app.asar modules to its unpacked copy', async () => {
    const triple = ({ 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin', 'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl', 'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc' } as Record<string, string>)[key]
    if (!triple) return
    const exe = process.platform === 'win32' ? 'codex.exe' : 'codex'
    for (const base of ['app.asar', 'app.asar.unpacked']) {
      for (const name of ['codex', `codex-${key}`]) {
        mkdirSync(join(app, base, 'node_modules', '@openai', name), { recursive: true })
        writeFileSync(join(app, base, 'node_modules', '@openai', name, 'package.json'), JSON.stringify({ name: `@openai/${name}` }))
      }
    }
    const bin = join(app, 'app.asar.unpacked', 'node_modules', '@openai', `codex-${key}`, 'vendor', triple, 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, exe), '')
    vi.resetModules()
    vi.doMock('node:module', async (original) => {
      const actual = await original<typeof import('node:module')>()
      return { ...actual, createRequire: (from: string | URL) => actual.createRequire(String(from).includes('engine-cloud') ? join(app, 'app.asar', 'out', 'main', 'index.js') : from) }
    })
    vi.doMock('electron', () => ({ app: { getPath: () => app }, net: {} }))
    const { codexBinary } = await import('../src/main/engine-cloud.js')
    expect(codexBinary()).toBe(join(realpathSync(bin), exe))
    vi.doUnmock('node:module')
    vi.doUnmock('electron')
  })
})
