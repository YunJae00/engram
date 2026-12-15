import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const RUNNER = 'apps/desktop/src/main/task-runner.ts'
const INBOX = 'packages/core/src/bot-inbox.ts'
const PRODUCT = /^(packages\/core\/src|apps\/desktop\/src)\/.*\.tsx?$/
const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__)\/|\.(test|spec)\.[^/]+$/
const ANYWHERE = [
  { call: 'claimNext', inside: ['pump'], file: RUNNER },
  { call: 'nextItem', inside: ['claimNext'], file: INBOX },
]
const IN_RUNNER = [
  { call: 'acquire', inside: ['pump', 'lend'] },
  { call: 'run', inside: ['pump'], once: true },
  { call: 'proceed', inside: ['run', 'proceed', 'direct', 'result'] },
  { call: 'direct', inside: ['run'] },
  { call: 'result', inside: ['run'] },
]
const GATES = /\bactiveChannels\s*\(|\banswering\b|\broutineLanes\b/
const ENTRY = new Set(['accept', 'chat'])

const named = node => {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name?.getText()
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parent && (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent))) return node.parent.name.getText()
  return undefined
}
const owners = node => { const found = []; for (let at = node.parent; at; at = at.parent) { const name = named(at); if (name) found.push(name) } return found }
const holder = node => { let at = node.parent; while (at && !ts.isFunctionLike(at)) at = at.parent; return at }
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)) }

export function nextItemProblems(files) {
  const problems = []
  for (const file of files.filter(one => PRODUCT.test(one.path) && !TEST_PATH.test(one.path))) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const seen = new Map()
    walk(source, node => {
      if (ts.isIdentifier(node) && node.text === 'INBOX_PRIORITY' && !ts.isVariableDeclaration(node.parent) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent) && !(file.path === INBOX && owners(node).includes('nextItem')))
        problems.push(`${file.path}:${line(source, node)}: INBOX_PRIORITY is read outside nextItem`)
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : undefined
      const rule = ANYWHERE.find(one => one.call === name) ?? (file.path === RUNNER ? IN_RUNNER.find(one => one.call === name) : undefined)
      if (rule) {
        const inside = owners(node)
        const count = (seen.get(rule.call) ?? 0) + 1
        seen.set(rule.call, count)
        if ((rule.file && rule.file !== file.path) || !rule.inside.some(one => inside.includes(one))) problems.push(`${file.path}:${line(source, node)}: ${rule.call}( is called outside ${rule.inside.join(' or ')}`)
        else if (rule.once && count > 1) problems.push(`${file.path}:${line(source, node)}: ${rule.call}( has a second call site`)
      }
      const entry = ts.isPropertyAccessExpression(callee) && ENTRY.has(callee.name.text) && callee.expression.getText() === 'tasks'
      if (!entry) return
      const body = holder(node)
      if (body) walk(body, inner => {
        const test = ts.isIfStatement(inner) || ts.isConditionalExpression(inner) ? (ts.isIfStatement(inner) ? inner.expression : inner.condition) : undefined
        if (test && inner.getStart(source) < node.getStart(source) && holder(inner) === body && GATES.test(test.getText(source))) problems.push(`${file.path}:${line(source, inner)}: a busy check stands between a request and the inbox`)
      })
    })
  }
  return [...new Set(problems)]
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..')
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'packages/core/src', 'apps/desktop/src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(path => PRODUCT.test(path))
  const problems = nextItemProblems(paths.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`next-item-scan: one ordering point across ${paths.length} files`)
}
