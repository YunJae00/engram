import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const PRODUCT = /^(packages\/core\/src|apps\/desktop\/src)\/.*\.tsx?$/
const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__)\/|\.(test|spec)\.[^/]+$/
const TEAM = 'apps/desktop/src/main/team-runner.ts'
const SENDER = { path: 'packages/core/src/company-tools.ts', inside: 'sendPeer' }
const HELPER_ONLY = [{ call: 'runOne', inside: 'supervise' }, { call: 'supervise', inside: 'dispatch' }]
const BUDGET = { name: 'TASK_TOKEN_BUDGET', path: 'packages/core/src/delegated-tasks.ts', inside: ['rootLeft'] }
const COMPARES = new Set([ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.MinusToken])

const named = node => {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name?.getText()
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parent && (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent))) return node.parent.name.getText()
  return undefined
}
const owners = node => { const found = []; for (let at = node.parent; at; at = at.parent) { const name = named(at); if (name) found.push(name) } return found }
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)) }
const property = (literal, name) => literal.properties.find(one => (ts.isPropertyAssignment(one) || ts.isShorthandPropertyAssignment(one)) && one.name.getText() === name)
const text = node => node && ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer)) ? node.initializer.text : undefined
const calls = (node, name) => { let found = false; walk(node, inner => { if (ts.isIdentifier(inner) && inner.text === name && !ts.isImportSpecifier(inner.parent)) found = true }); return found }

export function peerProblems(files) {
  const problems = []
  for (const file of files.filter(one => PRODUCT.test(one.path) && !TEST_PATH.test(one.path))) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    walk(source, node => {
      if (ts.isObjectLiteralExpression(node) && text(property(node, 'kind')) === 'bot' && property(node, 'botId') && !(file.path === SENDER.path && owners(node).includes(SENDER.inside)))
        problems.push(`${file.path}:${line(source, node)}: a request between bots is written outside ${SENDER.inside}`)
      if (ts.isIdentifier(node) && node.text === BUDGET.name && ts.isBinaryExpression(node.parent) && COMPARES.has(node.parent.operatorToken.kind) && !(file.path === BUDGET.path && owners(node).some(one => BUDGET.inside.includes(one))))
        problems.push(`${file.path}:${line(source, node)}: ${BUDGET.name} is compared outside ${BUDGET.inside.join(' or ')}`)
      if (file.path !== TEAM) return
      if (ts.isIdentifier(node) && node.text === 'runBot' && !ts.isImportSpecifier(node.parent) && !ts.isTypeQueryNode(node.parent) && !owners(node).includes('runOne'))
        problems.push(`${file.path}:${line(source, node)}: runBot is used outside runOne`)
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const rule = HELPER_ONLY.find(one => one.call === node.expression.text)
        if (rule && !owners(node).includes(rule.inside)) problems.push(`${file.path}:${line(source, node)}: ${rule.call}( is called outside ${rule.inside}`)
      }
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'runOne' && !/!m\.botId\b/.test(node.getText(source))) problems.push(`${file.path}:${line(source, node)}: runOne starts a member without checking it has no botId`)
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'dispatch' && calls(node, 'supervise') && !/peer\(id\)\s*\?\s*waitPeer\(/.test(node.getText(source))) problems.push(`${file.path}:${line(source, node)}: dispatch does not send a named bot's part to waitPeer before supervise`)
    })
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..')
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'packages/core/src', 'apps/desktop/src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(path => PRODUCT.test(path))
  const problems = peerProblems(paths.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`peer-scan: named bots work only through their inbox in ${paths.length} files`)
}
