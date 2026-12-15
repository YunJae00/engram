import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CODE = 'packages/core/src/bot-inbox.ts'
const REQUIRED = ['docs/spec/ANSWER-SPEC.md', 'docs/spec/TASK-TURN-STATES.md']
const quoted = name => `\`${name}\``

export function orderClause(code) {
  const priority = /INBOX_PRIORITY[^=]*=\s*\{([^}]*)\}/.exec(code)?.[1]
  const ties = /TIE_BREAK\s*=\s*\[([^\]]*)\]/.exec(code)?.[1]
  if (!priority || !ties) throw new Error(`${CODE}: INBOX_PRIORITY or TIE_BREAK was not found`)
  const kinds = [...priority.matchAll(/(\w+)\s*:\s*(\d+)/g)].sort((a, b) => Number(a[2]) - Number(b[2])).map(found => found[1])
  const keys = [...ties.matchAll(/'(\w+)'/g)].map(found => found[1])
  return { kinds, keys, text: `${kinds.map(quoted).join(', then ')}; inside a kind by ${keys.map(quoted).join(', then ')}` }
}

export function specOrderProblems(code, files) {
  const { kinds, text } = orderClause(code)
  const kind = `\`?(?:${kinds.join('|')})\`?`
  const states = new RegExp(`${kind}\\s*(?:,?\\s*then|>)\\s*${kind}|\\b(?:oldest|newest|earliest|latest) first\\b|\\bruns next\\b|\\bclaim order\\b|\\bfirst in,? first out\\b|\\bFIFO\\b`, 'i')
  const problems = []
  for (const file of files) {
    let stated = 0
    file.text.split('\n').forEach((line, index) => {
      if (!states.test(line)) return
      stated++
      if (!line.includes(text)) problems.push(`${file.path}:${index + 1}: the inbox order is stated without the full rule "${text}"`)
    })
    if (!stated && REQUIRED.includes(file.path)) problems.push(`${file.path}: the inbox order "${text}" is not stated`)
  }
  for (const path of REQUIRED) if (!files.some(file => file.path === path)) problems.push(`${path}: the spec file is missing`)
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..')
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'docs/**/*.md', '*.md'], { cwd: root, encoding: 'utf8' }).split('\n').filter(path => /^(docs\/spec\/[^/]+|[^/]+)\.md$/.test(path))
  const problems = specOrderProblems(readFileSync(join(root, CODE), 'utf8'), paths.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') })))
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`spec-order-scan: ${paths.length} files state the inbox order as the code has it`)
}
