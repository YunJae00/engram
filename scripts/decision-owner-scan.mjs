import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { repoPath } from './repo-path.mjs'

const root = resolve(import.meta.dirname, '..')
const walk = place => readdirSync(place, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(place, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(place, entry.name)] : [])
const files = [...walk(join(root, 'apps/desktop/src/renderer/src')), join(root, 'apps/desktop/src/main/rooms.ts'), join(root, 'packages/core/src/list-rows.ts')]
const OWNERS = new Set(['apps/desktop/src/renderer/src/components/TaskApprovals.tsx', 'apps/desktop/src/renderer/src/lib/botThreads.ts', 'apps/desktop/src/renderer/src/components/PressGate.tsx', 'apps/desktop/src/renderer/src/components/SubmitGate.tsx', 'apps/desktop/src/renderer/src/lib/useRoomDecision.ts', 'apps/desktop/src/renderer/src/lib/useAppEvents.ts', 'apps/desktop/src/renderer/src/state-slices.tsx'])
const config = ts.readConfigFile(join(root, 'apps/desktop/tsconfig.json'), ts.sys.readFile)
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, join(root, 'apps/desktop'))
const program = ts.createProgram(files, { ...parsed.options, incremental: false, noEmit: true })
const checker = program.getTypeChecker()
const scanned = new Set(files.map(file => repoPath(root, file)))
const has = (node, ...names) => { const type = checker.getNonNullableType(checker.getTypeAtLocation(node)); return names.every(name => (type.isUnion() ? type.types : [type]).some(one => one.getProperty(name))) }
const nameOf = node => ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined
const member = node => ts.isPropertyAccessExpression(node) ? { base: node.expression, name: node.name.text } : ts.isElementAccessExpression(node) ? { base: node.expression, name: nameOf(node.argumentExpression) } : undefined
const derives = (base, name) => ['question', 'approvals', 'awaitingEmployees'].includes(name) && has(base, 'approvals', 'state') || name === 'options' && has(base, 'role', 'text') || ['pressAsks', 'routineSubmit'].includes(name) && has(base, 'pressAsks', 'routineSubmit')
const problems = []
for (const source of program.getSourceFiles()) {
  const path = repoPath(root, source.fileName)
  if (!scanned.has(path) || OWNERS.has(path)) continue
  const visit = node => {
    const read = member(node)
    const stored = !!node.parent && ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    if (read?.name && !stored && derives(read.base, read.name)) problems.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const name = nameOf(node.propertyName ?? node.name), from = node.parent.parent
      const base = ts.isVariableDeclaration(from) ? from.initializer : ts.isParameter(from) ? from : undefined
      if (name && base && derives(base, name)) problems.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}
if (problems.length) { process.stderr.write(`A waiting or decision state is derived outside roomDecision:\n${problems.join('\n')}\n`); process.exitCode = 1 }
