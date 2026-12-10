import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const LIST = 'scripts/product-names.json'
const SELF = [LIST, 'scripts/repo-scan.test.mjs']

const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__|fixtures)\/|\.(test|spec)\.[^/]+$/
const occurrences = (text, name) => text.toLowerCase().split(name).length - 1

const wordAt = (word) => new RegExp(/^[a-z]/i.test(word) ? `(?<![a-z])${word}(?![a-z])` : word, 'i')

export function productNameProblems(files, { hard, pinned, retired = [] }) {
  const problems = []
  const words = retired.map(word => [word, wordAt(word)])
  const counts = Object.fromEntries(Object.keys(pinned).map(name => [name, { hits: 0, paths: 0 }]))
  for (const { path, text } of files) {
    if (SELF.includes(path)) continue
    for (const name of hard) {
      if (path.toLowerCase().includes(name)) problems.push(`${path}: the file name holds ${name}`)
      const line = text.split('\n').findIndex(one => one.toLowerCase().includes(name))
      if (line >= 0) problems.push(`${path}:${line + 1}: holds ${name}`)
    }
    for (const [word, pattern] of words) {
      if (pattern.test(path)) problems.push(`${path}: the file name holds the retired name ${word}`)
      const line = text.split('\n').findIndex(one => pattern.test(one))
      if (line >= 0) problems.push(`${path}:${line + 1}: holds the retired name ${word}`)
    }
    if (TEST_PATH.test(path)) continue
    for (const name of Object.keys(pinned)) {
      counts[name].hits += occurrences(text, name)
      if (path.toLowerCase().includes(name)) counts[name].paths += 1
    }
  }
  for (const [name, pin] of Object.entries(pinned)) {
    for (const kind of ['hits', 'paths']) {
      if (counts[name][kind] > pin[kind]) problems.push(`${name}: ${counts[name][kind]} ${kind}, ${LIST} allows ${pin[kind]}`)
    }
  }
  return problems
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const files = tracked.map(path => {
    const full = join(root, path)
    const bytes = existsSync(full) ? readFileSync(full) : Buffer.alloc(0)
    return { path, text: bytes.includes(0) ? '' : bytes.toString('utf8') }
  })
  const problems = productNameProblems(files, JSON.parse(readFileSync(join(root, LIST), 'utf8')))
  if (problems.length) {
    console.error(`repo-scan:\n${problems.join('\n')}`)
    process.exit(1)
  }
}
