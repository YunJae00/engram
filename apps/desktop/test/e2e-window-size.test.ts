import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const resizes = /\.(setContentSize|setSize|setBounds)\(/

test('specs resize a window only through the helper that waits for its page to take the new size', () => {
  const dir = new URL('../e2e/', import.meta.url)
  const direct = readdirSync(dir).filter(name => /\.(ts|mjs)$/.test(name) && name !== 'navigation.ts')
    .filter(name => resizes.test(readFileSync(new URL(name, dir), 'utf8')))
  expect(direct).toEqual([])
  const helper = readFileSync(new URL('navigation.ts', dir), 'utf8')
  const body = helper.slice(helper.indexOf('export async function windowSize'), helper.indexOf('\n}\n', helper.indexOf('export async function windowSize')))
  expect(body).toMatch(/waitForFunction\(.*innerWidth.*innerHeight/)
})

test('the resize scan catches a window grown straight from a spec and passes one grown through the helper', () => {
  expect(resizes.test("await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(700, 500))")).toBe(true)
  expect(resizes.test("win.setBounds({ width: 700 })")).toBe(true)
  expect(resizes.test('await windowSize(app, page, 700, 500)')).toBe(false)
})
