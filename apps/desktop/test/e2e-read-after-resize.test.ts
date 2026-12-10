import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const RESIZE = /setViewportSize\(|windowSize\(/
const racing = (text: string): number[] => {
  const lines = text.split('\n')
  return lines.flatMap((line, i) => RESIZE.test(line) && /^\s*expect\(await /.test(lines[i + 1] ?? '') ? [i + 2] : [])
}

test('a spec never reads the layout once right after a resize, before the window has applied it', () => {
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.ts')).flatMap(name => racing(readFileSync(new URL(name, dir), 'utf8')).map(line => `${name}:${line}`))).toEqual([])
})

test('the rule takes a waiting assertion or a waiting action after a resize', () => {
  const resize = 'await room.setViewportSize({ width: 700, height: 500 })'
  expect(racing(`${resize}\nexpect(await room.locator('.pane').evaluate(node => node.clientWidth)).toBe(300)`)).toEqual([2])
  expect(racing(`await windowSize(app, room, 700, 500)\n  expect(await room.locator('.pane').count()).toBe(0)`)).toEqual([2])
  expect(racing(`${resize}\nawait expect.poll(() => room.locator('.pane').evaluate(node => node.clientWidth)).toBe(300)`)).toEqual([])
  expect(racing(`${resize}\nawait room.getByRole('button', { name: 'Open' }).click()\nexpect(await room.locator('.pane').count()).toBe(1)`)).toEqual([])
})
