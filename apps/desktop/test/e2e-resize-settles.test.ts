import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const RESIZE = /setViewportSize\(|windowSize\(/
const oneShot = (text: string): number[] => {
  const lines = text.split('\n')
  return lines.flatMap((line, index) => RESIZE.test(line) && /^\s*expect\(await /.test(lines[index + 1] ?? '') ? [index + 2] : [])
}

test('a spec reads layout after a window resize only through a retrying check', () => {
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.ts')).flatMap(name => oneShot(readFileSync(new URL(name, dir), 'utf8')).map(line => `${name}:${line}`))).toEqual([])
})

test('the rule tells a one-shot read from a polled one', () => {
  const resize = 'await win.setViewportSize({ width: 700, height: 500 })'
  expect(oneShot(`${resize}\nexpect(await win.locator('.pane').evaluate(node => node.clientHeight > 0)).toBe(true)`)).toEqual([2])
  expect(oneShot(`await windowSize(app, win, 700, 500)\n  expect(await win.locator('.pane').count()).toBe(0)`)).toEqual([2])
  expect(oneShot(`${resize}\nawait expect.poll(() => win.locator('.pane').evaluate(node => node.clientHeight > 0)).toBe(true)`)).toEqual([])
  expect(oneShot(`${resize}\nawait expect(win.locator('.pane')).toBeVisible()`)).toEqual([])
  expect(oneShot(`${resize}\nawait win.getByRole('button', { name: 'Open' }).click()\nexpect(await win.locator('.pane').count()).toBe(1)`)).toEqual([])
})
