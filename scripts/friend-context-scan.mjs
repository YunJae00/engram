import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const PRODUCER = 'packages/core/src/shared-info.ts'
const PRODUCER_IMPORTS = new Set(['node:crypto', 'node:path', './audit-log.js', './bots.js', './capture/doc-extract.js', './company-tools.js', './delegated-tasks.js', './friend-exchange.js', './friends.js', './record-file.js', './schedule.js', './vault.js'])
const PERSONAL = /^(PERSON_MEMORY|TEAM_MEMORY)$|^(read|search|recall|load|find|open)\w*(Facts|Memory|Transcripts?|Notes?|Chats?|Turns?|Secrets?)$/
const PRODUCT = /^(packages\/[^/]+\/src|apps\/desktop\/src\/main)\/.*\.ts$/
const TEST_PATH = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[^/]+$/

const parse = ({ path, text }) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)) }
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

const answerCall = node => ts.isCallExpression(node) && node.expression.getText() === 'runBot' && node.arguments.some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(one => ts.isPropertyAssignment(one) && one.name.getText() === 'role' && ts.isStringLiteral(one.initializer) && one.initializer.text === 'answer'))
const enclosing = node => { let at = node.parent; while (at && !ts.isFunctionLike(at)) at = at.parent; return at }

export function friendContextProblems(files) {
  const problems = [], producers = []
  for (const file of files.filter(one => PRODUCT.test(one.path) && !TEST_PATH.test(one.path))) {
    const source = parse(file), imported = []
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue
      const from = statement.moduleSpecifier.text
      if (file.path === PRODUCER && !PRODUCER_IMPORTS.has(from)) problems.push(`${file.path}:${line(source, statement)}: the shared-info producer imports ${from}, which is not on its list`)
      const names = statement.importClause?.namedBindings
      if (names && ts.isNamedImports(names)) imported.push(...names.elements.map(one => ({ name: (one.propertyName ?? one.name).text, node: one })))
    }
    walk(source, node => {
      if (!answerCall(node)) return
      producers.push(`${file.path}:${line(source, node)}`)
      for (const one of imported.filter(one => PERSONAL.test(one.name))) problems.push(`${file.path}:${line(source, one.node)}: the file that runs the answer step imports ${one.name}, which reads personal data`)
      let built = false
      walk(enclosing(node) ?? source, inner => { if (ts.isCallExpression(inner) && inner.expression.getText() === 'sharedFor') built = true })
      if (!built) problems.push(`${file.path}:${line(source, node)}: the answer step's context is not built by sharedFor`)
    })
  }
  if (producers.length !== 1) problems.push(`the answer step must run in exactly one place, found ${producers.length}: ${producers.join(', ')}`)
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '-z', 'packages', 'apps/desktop/src/main'], { cwd: root, encoding: 'utf8' }).split('\0').filter(path => PRODUCT.test(path))
  const problems = friendContextProblems(tracked.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  if (problems.length) {
    console.error(`friend-context-scan:\n${problems.join('\n')}`)
    process.exit(1)
  }
}
