import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import ts from 'typescript'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const DIRS = ['packages/core/src', 'apps/desktop/src/main']
const LEDGER = 'packages/core/src/job-ledger.ts'
const PARTS = new Set(['m', 'member'])
const ASSIGNED = /([A-Za-z_$][\w$]*)[!?]?\.state\s*=(?!=)[^;}\n]*'(?:done|failed|stopped)'/g
const MERGED = /Object\.assign\(\s*([A-Za-z_$][\w$]*)[^\n]*?\bstate:\s*'(?:done|failed|stopped)'/g

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [])
function offenders(text: string): string[] {
  return [...text.matchAll(ASSIGNED), ...text.matchAll(MERGED)].filter(hit => !PARTS.has(hit[1]!)).map(hit => hit[0].slice(0, 80))
}

it('a task reaches done, failed or stopped only inside the job ledger; everywhere else only a part may be set to an ended state', () => {
  const found = DIRS.flatMap(dir => files(join(ROOT, dir))).flatMap(file => {
    const name = relative(ROOT, file).split('\\').join('/')
    return name === LEDGER ? [] : offenders(readFileSync(file, 'utf8')).map(hit => `${name}: ${hit}`)
  })
  expect(found).toEqual([])
  expect(offenders(readFileSync(join(ROOT, LEDGER), 'utf8'))).toHaveLength(1)
})

it('the scan catches a plain, a conditional and a merged assignment on any receiver that is not a part, and leaves parts and comparisons alone', () => {
  expect(offenders('task.state = \'done\'')).toHaveLength(1)
  expect(offenders('t.state = cancelled ? \'stopped\' : \'failed\'')).toHaveLength(1)
  expect(offenders('job!.state = \'failed\'; logTask(job, x)')).toHaveLength(1)
  expect(offenders('Object.assign(open, { result, state: \'stopped\' })')).toHaveLength(1)
  expect(offenders('x.state=\'done\'')).toHaveLength(1)
  expect(offenders('m.state = \'failed\'; member.state = \'done\'; Object.assign(m, { state: \'failed\' })')).toEqual([])
  expect(offenders('if (t.state === \'done\') t.state = \'waiting\'; const live = t.state !== \'failed\'')).toEqual([])
})

const SWALLOWED = /appendBotTurn\([^\n]*\.catch\(\s*\(\)\s*=>\s*(?:undefined|\{\s*\}|null)\s*\)/g

it('no turn written to a thread drops its write failure unseen: the writer logs it or tells its caller', () => {
  const found = DIRS.flatMap(dir => files(join(ROOT, dir))).flatMap(file => (readFileSync(file, 'utf8').match(SWALLOWED) ?? []).map(hit => `${relative(ROOT, file)}: ${hit.slice(0, 60)}`))
  expect(found).toEqual([])
  expect('await appendBotTurn(paths, id, turn).catch(() => undefined)'.match(SWALLOWED)).toHaveLength(1)
  expect('await appendBotTurn(paths, id, turn).catch(() => {})'.match(SWALLOWED)).toHaveLength(1)
  expect('await appendBotTurn(paths, id, turn).catch(error => flog(\'chat\', error))'.match(SWALLOWED)).toBeNull()
})

it('the answer writer tells the turn\'s outcome when its write failed, and a stop with no room goes through each room\'s stop', () => {
  const ipc = readFileSync(join(ROOT, 'apps/desktop/src/main/ipc.ts'), 'utf8')
  expect(ipc).toContain('if (!kept && outcome) turnOutcomes.set(channel, { ...outcome, unkept: true })')
  const stop = readFileSync(join(ROOT, 'apps/desktop/src/main/turn-stop.ts'), 'utf8')
  expect(stop).toContain('await Promise.all([...new Set([...work.channels(), ...await jobs()])].map(room))')
  expect(stop.match(/stopTurn\(/g)).toHaveLength(1)
})

it('the task runner counts parts as told in one place, only after a turn that spoke and was stored', () => {
  const runner = readFileSync(join(ROOT, 'apps/desktop/src/main/task-runner.ts'), 'utf8')
  expect(runner.match(/markTold\([^\n]*/g)).toHaveLength(1)
  expect(runner).toContain('if (extra?.report && spoke) { markTold(t, told); if (lateOwed(t)) lateShown(t, started) }')
  expect(runner).toContain('const spoke = !!outcome && !outcome.unkept && !outcome.asked && !outcome.errored && !outcome.budgetExhausted && !!outcome.answer.trim()')
})

it('every failed transition asks the lead for a closing turn, and a job is only replaced through the ledger\'s set-aside', () => {
  const runner = readFileSync(join(ROOT, 'apps/desktop/src/main/task-runner.ts'), 'utf8')
  expect(runner).toContain('end = ending ? ending(t) : failed ? {} : undefined')
  expect(runner).toContain('closing: true, context')
  expect(readFileSync(join(ROOT, 'apps/desktop/src/main/task-closing.ts'), 'utf8')).not.toContain('unfinishedLine')
  expect(runner).toContain('(outcome?.errored && !extra?.quiet)')
  expect(runner.match(/Replaced by a new message/g)).toHaveLength(1)
  expect(runner).toContain('if (!setAside(x, ')
})

it('the note that the late parts were shown is written only by the runner, after the interim answer is stored', () => {
  const writers = DIRS.flatMap(dir => files(join(ROOT, dir))).filter(file => /lateShown\(|lateTold = /.test(readFileSync(file, 'utf8'))).map(file => relative(ROOT, file).split('\\').join('/'))
  expect(writers.sort()).toEqual(['apps/desktop/src/main/task-runner.ts', 'packages/core/src/company-tools.ts'])
})

it('a turn counts as errored only when its fixed line was stored, and the closing line\'s write failure reaches the task write', () => {
  const chat = readFileSync(join(ROOT, 'apps/desktop/src/main/ipc.ts'), 'utf8').split('\n').filter(line => /errored: /.test(line))
  expect(chat).toHaveLength(2)
  for (const line of chat) expect(line.trim()).toMatch(/^if \(stored\) turnOutcomes\.set\(/)
  const closing = readFileSync(join(ROOT, 'apps/desktop/src/main/task-closing.ts'), 'utf8')
  expect(closing).toContain('await appendBotTurn(')
  expect(closing).not.toMatch(/\.catch\((?!\(\) => \[\])/)
})

it('a failure marker never serves as proof that a closing message was kept', () => {
  const unsafe = (code: string): string[] => {
    const file = ts.createSourceFile('task-runner.ts', code, ts.ScriptTarget.Latest, true)
    const found: string[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isReturnStatement(node) && node.expression && /(?:failure|failed|error)/i.test(node.expression.getText(file)) && ts.isBinaryExpression(node.expression) && node.expression.operatorToken.kind === ts.SyntaxKind.BarBarToken) found.push(node.expression.getText(file))
      ts.forEachChild(node, visit)
    }
    visit(file)
    return found
  }
  expect(unsafe(readFileSync(join(ROOT, 'apps/desktop/src/main/task-runner.ts'), 'utf8'))).toEqual([])
  expect(unsafe('function close() { return kept || !!closingFailure }')).toHaveLength(1)
  expect(unsafe('function close() { return delivered || failed }')).toHaveLength(1)
  expect(unsafe('function close() { return delivered || fallbackWritten }')).toEqual([])
})
