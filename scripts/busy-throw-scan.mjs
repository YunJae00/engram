import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const PRODUCT = /^(packages\/core\/src|apps\/desktop\/src)\/.*\.tsx?$/
const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__)\/|\.(test|spec)\.[^/]+$/
const WORDS = /still working/i
const PART_TAG = { path: 'packages/core/src/job-ledger.ts', property: 'running', holder: 'tag' }

const walk = (node, visit) => { visit(node); ts.forEachChild(node, child => walk(child, visit)) }
const line = (source, node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
const declared = node => { let at = node.parent; while (at && (ts.isElementAccessExpression(at) || ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isSatisfiesExpression(at))) at = at.parent; return at && ts.isVariableDeclaration(at) ? at : undefined }
const partTag = (path, node) => path === PART_TAG.path && ts.isStringLiteral(node) && node.text === 'still working' && ts.isPropertyAssignment(node.parent) && node.parent.name.getText() === PART_TAG.property
  && ts.isObjectLiteralExpression(node.parent.parent) && declared(node.parent.parent)?.name.getText() === PART_TAG.holder
const throwsInside = node => { let found = false; walk(node, inner => { if (ts.isThrowStatement(inner)) found = true }); return found }
const asksChannels = node => { let found = false; walk(node, inner => { if (ts.isCallExpression(inner) && inner.expression.getText() === 'channels.has') found = true }); return found }

export function busyThrowProblems(files) {
  const problems = []
  for (const file of files.filter(one => PRODUCT.test(one.path) && !TEST_PATH.test(one.path))) {
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    walk(source, node => {
      const text = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isRegularExpressionLiteral(node) || ts.isJsxText(node) ? node.text : undefined
      if (text !== undefined && WORDS.test(text) && !partTag(file.path, node)) problems.push(`${file.path}:${line(source, node)}: "still working" in product code; a busy bot queues the message instead`)
      if (ts.isIfStatement(node) && asksChannels(node.expression) && throwsInside(node.thenStatement)) problems.push(`${file.path}:${line(source, node)}: a throw on a busy channel; a busy bot queues the message instead`)
    })
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..')
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'packages/core/src', 'apps/desktop/src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(path => PRODUCT.test(path))
  const problems = busyThrowProblems(paths.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`busy-throw-scan: no busy refusal in ${paths.length} files`)
}
