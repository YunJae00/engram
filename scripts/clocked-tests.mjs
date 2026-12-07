import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const CLOCK = /\b(setTimeout|setInterval|setImmediate)\s*\(|\b(Date|performance)\.now\s*\(|\b(advanceTimers|runAllTimers|runOnlyPendingTimers|runToLast)\w*\b|timers\/promises|\brunCases\s*\(|\b(timeout|deadline|settle)Ms\s*:\s*[1-9]/

const TEST_FILE = /^(packages\/[^/]+\/(src|test)\/.*\.test\.ts|apps\/desktop\/test\/.*\.test\.ts|orchestration\/.*\.test\.mjs)$/

const candidates = (from, spec) => {
  const base = join(dirname(from), spec)
  return /[\\/]test[\\/]/.test(base) ? [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`] : []
}

const onDisk = path => statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : undefined

export function clocked(file, read = onDisk, seen = new Set()) {
  if (seen.has(file)) return false
  seen.add(file)
  const text = read(file)
  if (text === undefined) return false
  if (CLOCK.test(text)) return true
  return [...text.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]|\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)]
    .some(match => candidates(file, match[1] ?? match[2]).some(next => clocked(next, read, seen)))
}

const testFiles = (root = ROOT) => execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(file => TEST_FILE.test(file))

export const clockedTests = (root = ROOT) => testFiles(root).filter(file => clocked(join(root, file)))
