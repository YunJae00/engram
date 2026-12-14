import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { repoPath } from './repo-path.mjs'

const root = resolve(import.meta.dirname, '..')
const roots = ['packages/core/src', 'apps/desktop/src']
const files = roots.flatMap(dir => {
  const walk = place => readdirSync(place, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(place, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(place, entry.name)] : [])
  return walk(join(root, dir))
})
const product = new Set(files.map(file => repoPath(root, file)))
const config = ts.readConfigFile(join(root, 'apps/desktop/tsconfig.json'), ts.sys.readFile)
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, join(root, 'apps/desktop'))
const program = ts.createProgram(files, { ...parsed.options, incremental: false, noEmit: true })
const checker = program.getTypeChecker()
const problems = []
const ledger = 'packages/core/src/job-ledger.ts', OWNERS = ['transitionJob', 'jobDraft']
const placed = declaration => repoPath(root, declaration.getSourceFile().fileName)
const taskField = symbol => symbol?.declarations?.some(declaration => placed(declaration) === 'packages/core/src/delegated-tasks.ts' && ts.isPropertySignature(declaration) && ts.isInterfaceDeclaration(declaration.parent) && declaration.parent.name.text === 'DelegatedTask')
const ownerSetter = symbol => symbol?.declarations?.some(declaration => ts.isSetAccessorDeclaration(declaration) && placed(declaration) === ledger)
const shapes = type => type.isUnionOrIntersection() ? type.types.flatMap(shapes) : [type]
const taskType = node => shapes(checker.getTypeAtLocation(node)).some(type => checker.getPropertiesOfType(type).some(taskField))
const moved = base => ownerSetter(checker.getTypeAtLocation(base).getProperty('state'))
const closeType = node => shapes(checker.getTypeAtLocation(node)).some(type => type.getProperty('phase')?.declarations?.some(declaration => placed(declaration) === 'packages/core/src/delegated-tasks.ts' && ts.isPropertySignature(declaration)))
const nameOf = node => ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node) ? node.text : undefined
const member = node => ts.isPropertyAccessExpression(node) ? { base: node.expression, name: node.name.text } : ts.isElementAccessExpression(node) ? { base: node.expression, name: nameOf(node.argumentExpression) } : undefined
const guarded = node => {
  const property = member(node)
  return !!property && (property.name === 'state' && taskType(property.base) && !moved(property.base) || property.name === 'close' && taskType(property.base) || ['key', 'covers', 'phase', 'draft', 'fixedKind', 'calls', 'files', 'asked', 'final'].includes(property.name) && closeType(property.base))
}
const assigned = node => {
  if (guarded(node)) return true
  if (ts.isParenthesizedExpression(node)) return assigned(node.expression)
  if (ts.isObjectLiteralExpression(node)) return node.properties.some(property => ts.isPropertyAssignment(property) && assigned(property.initializer) || ts.isShorthandPropertyAssignment(property) && assigned(property.name) || ts.isSpreadAssignment(property) && assigned(property.expression))
  if (ts.isArrayLiteralExpression(node)) return node.elements.some(assigned)
  return false
}
const transition = node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'transitionJob'
for (const source of program.getSourceFiles()) {
  if (!product.has(repoPath(root, source.fileName))) continue
  const visit = node => {
    let owner = node.parent
    while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
    const allowed = repoPath(root, source.fileName) === ledger && OWNERS.includes(owner?.name?.text)
    let bad = false
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) bad = assigned(node.left) || taskType(node.left) && ts.isObjectLiteralExpression(node.right) && node.right.properties.some(property => ts.isPropertyAssignment(property) && ['state', 'close'].includes(nameOf(property.name)))
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) bad = guarded(node.operand)
    if (ts.isDeleteExpression(node)) bad = guarded(node.expression)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object') {
      const method = node.expression.name.text
      if (method === 'assign' && node.arguments[0] && taskType(node.arguments[0]) && !node.arguments.slice(1).every(transition)) bad = true
      if ((method === 'defineProperty' || method === 'defineProperties') && node.arguments[0] && taskType(node.arguments[0])) bad = method === 'defineProperties' || ['state', 'close'].includes(nameOf(node.arguments[1]))
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Reflect' && node.expression.name.text === 'set' && node.arguments[0] && taskType(node.arguments[0]) && ['state', 'close'].includes(nameOf(node.arguments[1]))) bad = true
    if (bad && !allowed) problems.push(`${repoPath(root, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
    ts.forEachChild(node, visit)
  }
  visit(source)
}
if (problems.length) { process.stderr.write(`Job state writers outside transitionJob:\n${problems.join('\n')}\n`); process.exitCode = 1 }
