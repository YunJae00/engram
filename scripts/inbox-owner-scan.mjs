import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const PRODUCT = /^(packages\/core\/src|apps\/desktop\/src)\/.*\.tsx?$/
const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__)\/|\.(test|spec)\.[^/]+$/
const INBOX = 'packages/core/src/bot-inbox.ts'
const SOURCES = new Set(['core', './bot-inbox.js'])
const MOVES = ['finish', 'park', 'resumeItem', 'pass', 'requeueClaimed', 'recoverInbox']
const MOVERS = ['apps/desktop/src/main/task-runner.ts', 'apps/desktop/src/main/runner.ts']
const WRITERS = [
  { what: 'a request between bots', path: 'packages/core/src/company-tools.ts', inside: 'sendPeer', match: item => item.kind === 'bot' },
  { what: 'a reply coming home', path: 'apps/desktop/src/main/task-runner.ts', inside: 'peerDone', match: (_item, id) => /\breplyItemId\(|['`]reply:/.test(id) },
  { what: 'a result step owed', path: 'apps/desktop/src/main/task-runner.ts', inside: 'owe', match: (_item, id) => /\bowedItemId\(|['`]report:/.test(id) },
]

const named = node => {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name?.getText()
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parent && (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent))) return node.parent.name.getText()
  return undefined
}
const owners = node => { const found = []; for (let at = node.parent; at; at = at.parent) { const name = named(at); if (name) found.push(name) } return found }
const scope = node => { for (let at = node.parent; at; at = at.parent) if (ts.isFunctionLike(at)) return at; return node.getSourceFile() }
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)) }

function imported(source) {
  const names = new Map()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !SOURCES.has(statement.moduleSpecifier.text)) continue
    for (const one of statement.importClause?.namedBindings?.elements ?? []) if (!one.isTypeOnly) names.set(one.name.text, (one.propertyName ?? one.name).text)
  }
  return names
}

function idText(literal, source) {
  const id = literal.properties.find(one => one.name?.getText() === 'id')
  if (!id) return ''
  const value = ts.isShorthandPropertyAssignment(id) ? id.name : ts.isPropertyAssignment(id) ? id.initializer : undefined
  if (!value) return ''
  if (!ts.isIdentifier(value)) return value.getText(source)
  let found = ''
  walk(scope(literal), node => { if (!found && ts.isVariableDeclaration(node) && node.name.getText() === value.text && node.initializer) found = node.initializer.getText(source) })
  return found
}

const kindOf = literal => {
  const kind = literal.properties.find(one => ts.isPropertyAssignment(one) && one.name.getText() === 'kind')
  return kind && ts.isStringLiteralLike(kind.initializer) ? kind.initializer.text : undefined
}

export function inboxOwnerProblems(files) {
  const problems = []
  for (const file of files.filter(one => PRODUCT.test(one.path) && !TEST_PATH.test(one.path) && one.path !== INBOX)) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const names = imported(source)
    walk(source, node => {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !names.has(node.expression.text)) return
      const call = names.get(node.expression.text)
      if (MOVES.includes(call) && !MOVERS.includes(file.path)) problems.push(`${file.path}:${line(source, node)}: ${call}( moves an inbox item outside ${MOVERS[0]}`)
      if (call !== 'enqueue') return
      const literal = node.arguments.find(arg => ts.isObjectLiteralExpression(arg))
      if (!literal) return
      const item = { kind: kindOf(literal) }, id = idText(literal, source)
      for (const rule of WRITERS) if (rule.match(item, id) && !(file.path === rule.path && owners(node).includes(rule.inside))) problems.push(`${file.path}:${line(source, node)}: ${rule.what} is enqueued outside ${rule.inside}`)
    })
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..')
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'packages/core/src', 'apps/desktop/src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(path => PRODUCT.test(path))
  const problems = inboxOwnerProblems(paths.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`inbox-owner-scan: inbox items move and are written by their one owner in ${paths.length} files`)
}
