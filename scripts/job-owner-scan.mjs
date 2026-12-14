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
for (const source of program.getSourceFiles()) {
  if (!product.has(repoPath(root, source.fileName))) continue
  const visit = node => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && ['state', 'close'].includes(node.left.name.text)) {
      const symbol = checker.getSymbolAtLocation(node.left.name)
      const taskField = symbol?.declarations?.some(declaration => repoPath(root, declaration.getSourceFile().fileName) === 'packages/core/src/delegated-tasks.ts' && ts.isPropertySignature(declaration) && declaration.parent.name?.text === 'DelegatedTask')
      let owner = node.parent
      while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
      const allowed = repoPath(root, source.fileName) === 'packages/core/src/job-ledger.ts' && owner?.name?.text === 'transitionJob'
      if (taskField && !allowed) problems.push(`${repoPath(root, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
if (problems.length) { process.stderr.write(`Job state writers outside transitionJob:\n${problems.join('\n')}\n`); process.exitCode = 1 }
