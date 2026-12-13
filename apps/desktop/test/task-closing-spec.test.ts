import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createTask, TASK_END_REASONS, type DelegatedTask } from 'core'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { closingAnswer, type TaskEndReason } from '../src/main/task-closing.js'
import { setup } from './task-runner-fixture.js'

const spec = readFileSync(new URL('../../../docs/spec/ANSWER-SPEC.md', import.meta.url), 'utf8')

it('keeps the answer spec identical to the cut base and limits host closing lines to its catalog', () => {
  expect(createHash('sha256').update(spec).digest('hex')).toBe('0744b24d287735f9fa78ce2bf4f146dcf61afc9483e725ed57ecaf560e476a24')
  expect(spec).toContain('Two fixed lines are the only host text')
  expect(readdirSync(new URL('../src/main/locale/', import.meta.url)).sort()).toEqual(['back-line.ts', 'stop-words.ts'])
  const stopSource = readFileSync(new URL('../src/main/locale/stop-words.ts', import.meta.url))
  expect(createHash('sha256').update(stopSource).digest('hex')).toBe('a607be1dbe21cd2d904b8a0f506c54fdf42f2e9ad19eefc391b7815d86ddb95b')
  expect(closingAnswer('stopped', undefined, true)).toBe('멈췄어요.')
  expect(closingAnswer('auth', undefined, true)).toContain('AI가 아직 연결되지 않았어요.')
  expect(closingAnswer('quota', undefined, true)).toContain('AI 사용 한도에 도달했어요.')
})

it.each(['done', 'failed', 'stopped', 'token-cap', 'turn-cap', 'auth', 'quota'] as const)('selects one closing answer for %s without creating a model call', async reason => {
  const t = await setup(async () => { throw new Error('No model call is allowed here') })
  const task = await createTask(t.paths, '항만별 안전 점검 결과를 비교해 줘', 'bot-1') as DelegatedTask
  task.team = { ask: task.goal, hires: 2, maxHires: 4, maxDepth: 2, big: false, members: [
    { id: 'a', parentId: null, depth: 0, role: '지민', brief: '동쪽 항만', state: 'failed', ended: 'error', sessionKey: 'a', hiredAt: task.createdAt },
    { id: 'b', parentId: null, depth: 0, role: '서연', brief: '서쪽 항만', state: 'failed', ended: 'no-result', sessionKey: 'b', hiredAt: task.createdAt },
  ] }
  const draft = '지민은 오류로, 서연은 자료를 찾지 못해 결과가 없어요.'
  const answer = closingAnswer(reason as TaskEndReason, task, true, draft)
  expect(answer).toBeTruthy()
  expect(typeof answer).toBe('string')
  if (reason === 'done' || reason === 'failed') {
    expect(answer).toContain('지민')
    expect(answer).toContain('서연')
    expect(answer).toContain('오류')
  }
  expect(t.sent).toHaveLength(0)
})

it.each(TASK_END_REASONS)('keeps the recorded closing cause for %s', async reason => {
  const t = await setup(async () => { throw new Error('No model call is allowed here') })
  const task = await createTask(t.paths, '서해안 조수 시간을 확인해 줘', 'bot-1') as DelegatedTask
  task.endReason = reason
  task.team = { ask: task.goal, hires: 1, maxHires: 4, maxDepth: 2, big: false, members: [
    { id: 'a', parentId: null, depth: 0, role: '다온', brief: '조수 시간', state: 'failed', ended: 'no-result', sessionKey: 'a', hiredAt: task.createdAt },
  ] }
  const draft = `다온: ${reason} 때문에 결과가 없어요.`
  const answer = closingAnswer(reason, task, true, draft)
  if (reason === 'auth') expect(answer).toContain('AI가 아직 연결되지 않았어요.')
  else if (reason === 'stopped') expect(answer).toBe('멈췄어요.')
  else if (reason === 'quota') expect(answer).toContain('AI 사용 한도에 도달했어요.')
  else if (reason === 'empty-closing-call' || reason === 'closing-call-failed') expect(answer).toBe(draft)
  else { expect(answer).toBe(draft); expect(answer).toContain('다온') }
  if (reason !== 'quota') expect(answer).not.toContain('AI 사용 한도에 도달했어요.')
  expect(t.sent).toHaveLength(0)
})

it.each(['no-result', 'empty-closing-call', 'closing-call-failed', 'token-cap', 'turn-cap'] as const)('does not invent a cause after %s', async reason => {
  const t = await setup(async () => { throw new Error('No model call is allowed here') })
  const task = await createTask(t.paths, '동해안 조수 시간을 확인해 줘', 'bot-1') as DelegatedTask
  task.answered = true
  task.result = '확인할게요.'
  task.team = { ask: task.goal, hires: 1, maxHires: 4, maxDepth: 2, big: false, members: [
    { id: 'a', parentId: null, depth: 0, role: '서연', brief: '조수 시간', state: 'failed', ended: 'no-result', sessionKey: 'a', hiredAt: task.createdAt },
  ] }
  expect(closingAnswer(reason, task, true)).toBe('도우미: 결과를 받지 못했어요.')
})

it('does not turn an unrecorded classifier fallback into a concrete failure cause', () => {
  const ledger = readFileSync(new URL('../../../packages/core/src/job-ledger.ts', import.meta.url), 'utf8')
  const runner = readFileSync(new URL('../src/main/task-runner.ts', import.meta.url), 'utf8')
  const closing = readFileSync(new URL('../src/main/task-closing.ts', import.meta.url), 'utf8')
  const mapper = closing.slice(closing.indexOf('export function closingAnswer'), closing.indexOf('export async function closeTask'))
  expect(ledger).not.toMatch(/m\.ended\s*\?\?\s*'(?:error|no-result|timed-out)'/)
  const concreteFallback = /\?\?\s*'(?:stopped|never-started|stalled|timed-out|error|no-result)'/g
  expect(ledger.match(concreteFallback)).toBeNull()
  expect(runner.match(concreteFallback)).toBeNull()
  expect(mapper.match(concreteFallback)).toBeNull()
  const inventedLine = /(?:\?\?|\|\||default:\s*return)\s*(?:['"`]|\w*(?:Line|Message)\()/
  expect(mapper).not.toMatch(inventedLine)
  expect("return draft || 'I finished it.'").toMatch(inventedLine)
  expect('default: return usageLimitMessage(true)').toMatch(inventedLine)
  expect(mapper).not.toMatch(/case '(?:empty-closing-call|closing-call-failed)'[^\n]*return\s+(?:['"`]|\w*Message\()/)
  expect("const cause = event.reason ?? 'stopped'".match(concreteFallback)).toHaveLength(1)
  expect(runner).not.toMatch(/closingCalls[^\n]*\?\s*'turn-cap'/)
  expect(runner).not.toContain('taskLimitMessage(')
  expect(closing).not.toContain('taskLimitMessage')
  expect(runner).toContain("closingAnswer(task.closingFailure ?? task.endReason ?? 'unknown'")
  expect(runner).not.toMatch(/deps\.deliver\([^,]+,\s*['"`]/)
  expect(closingAnswer('unknown', undefined, true)).toBeUndefined()
})

it('all closing retries use the capped ledger and never schedule themselves', () => {
  const source = readFileSync(new URL('../src/main/task-runner.ts', import.meta.url), 'utf8')
  const closing = source.slice(source.indexOf('const failureLine ='), source.indexOf('type Ending ='))
  const ledger = readFileSync(new URL('../src/main/closing-ledger.ts', import.meta.url), 'utf8')
  expect(ledger).toContain('const CLOSING_TRIES = 3')
  expect(source).toContain('const closingLedger = new Map<string, ClosingEntry>()')
  expect(closing).toContain('attempt < CLOSING_TRIES')
  expect(source).toContain('nextClosing(closingLedger.get(key), move)')
  expect(source).toContain('jobParts(task).filter(part => !part.told).map(part => `${task.id}/${part.id}`)')
  expect(closing).not.toMatch(/setTimeout\(|retryClosingLine|closingLineTimers|closingDeferred|closingRetried/)
  expect('setTimeout(() => retryClosingLine(id), 30_000)').toMatch(/setTimeout\(|retryClosingLine/)
})

it('every task-runner fallback delivery comes from the typed closing mapper', () => {
  const writes = (code: string): string[] => {
    const source = ts.createSourceFile('task-runner.ts', code, ts.ScriptTarget.Latest, true)
    const found: string[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const call = node.expression.getText(source)
        if (call === 'deps.deliver') found.push(node.arguments[1]?.getText(source) ?? '')
        if (call === 'appendBotTurn' && node.arguments.some(arg => arg.getText(source).includes("role: 'assistant'"))) found.push(call)
        if (call === 'deps.broadcast' && node.arguments.some(arg => /type: 'chat:(?:done|error)'/.test(arg.getText(source)))) found.push(call)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return found
  }
  const source = readFileSync(new URL('../src/main/task-runner.ts', import.meta.url), 'utf8')
  expect(writes(source)).toEqual(['notice', 'task.unshown', 'backLine(closingLang(await readBotTranscript(paths, task.botId, 6).catch(() => []), task.goal) === \'ko\')'])
  for (const unsafe of ["deps.deliver(channel, '작업이 실패했어요.')", "appendBotTurn(paths, id, { role: 'assistant', text: '작업이 실패했어요.' })", "deps.broadcast({ type: 'chat:done', channel, text: '작업이 실패했어요.' })", "deps.broadcast({ type: 'chat:error', channel, message: '작업이 실패했어요.' })"]) expect(writes(`try {} catch { ${unsafe} }`)).not.toEqual([])
  const fallback = source.slice(source.indexOf('const failureLine ='), source.indexOf('const close ='))
  expect(fallback).toContain('const notice = closingAnswer(')
  expect(fallback).not.toMatch(/(?:const|let)\s+notice\s*=\s*['"`]/)
})
