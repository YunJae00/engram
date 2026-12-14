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
const taskField = symbol => symbol?.declarations?.some(declaration => repoPath(root, declaration.getSourceFile().fileName) === 'packages/core/src/delegated-tasks.ts' && ts.isPropertySignature(declaration) && declaration.parent.name?.text === 'DelegatedTask')
for (const source of program.getSourceFiles()) {
  if (!product.has(repoPath(root, source.fileName))) continue
  const visit = node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && ['state', 'close'].includes(node.left.name.text)) {
      const symbol = checker.getSymbolAtLocation(node.left.name)
      let owner = node.parent
      while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
      const allowed = repoPath(root, source.fileName) === 'packages/core/src/job-ledger.ts' && owner?.name?.text === 'transitionJob'
      if (taskField(symbol) && !allowed) problems.push(`${repoPath(root, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(source) === 'Object' && node.expression.name.text === 'assign' && node.arguments[0] && node.arguments.slice(1).some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(property => ts.isPropertyAssignment(property) && ['state', 'close'].includes(property.name.getText(source))))) {
      const state = checker.getTypeAtLocation(node.arguments[0]).getProperty('state')
      if (taskField(state)) problems.push(`${repoPath(root, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
if (problems.length) { process.stderr.write(`Job state writers outside transitionJob:\n${problems.join('\n')}\n`); process.exitCode = 1 }
