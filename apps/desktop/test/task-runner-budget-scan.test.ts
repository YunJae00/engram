import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'

it('keeps every task-runner model send inside the shared cap and usage accounting', () => {
  const source = ts.createSourceFile('task-runner.ts', readFileSync(new URL('../src/main/task-runner.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const sends: string[] = []
  const visit = (node: ts.Node, owner = ''): void => {
    const named = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isArrowFunction(node.initializer) ? node.name.text : owner
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'deps.send') sends.push(named)
    ts.forEachChild(node, child => visit(child, named))
  }
  visit(source)
  expect(sends).toEqual(['callModel'])
  const body = source.text.slice(source.text.indexOf('const callModel ='), source.text.indexOf('const limitLine ='))
  expect(body).toContain('TASK_CLOSING_RESERVE')
  expect(body).toContain('t.turns++')
  expect(body).toContain('t.tokensUsed =')
  expect(body).toContain('tokenBudget: { value: budget')
})
