import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const once = (text: string): number[] => {
  const readers = ['readBotTranscript', 'listTasks', 'room', 'jobs']
  for (const [, name, body] of text.matchAll(/const (\w+) = async \([^\n]*?=> ([^\n]*)/g)) if (readers.some(one => body!.includes(`${one}(`))) readers.push(name!)
  const read = new RegExp(`^\\s*expect\\(\\(*await (?:${readers.join('|')})\\(`)
  return text.split('\n').flatMap((line, at) => read.test(line) && !/\)\.not\.|\.toEqual\(\[\]\)/.test(line) ? [at + 1] : [])
}

test('a spec never expects words in the store from one single read: a reply is on the screen before it is stored', () => {
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.ts')).flatMap(name => once(readFileSync(new URL(name, dir), 'utf8')).map(line => `${name}:${line}`))).toEqual([])
})

test('the rule takes a waiting read, a check that something is absent, and finds a read behind a helper of the spec', () => {
  expect(once("expect(await room(paths, bot)).toEqual(['나>몇 시야?'])")).toEqual([1])
  expect(once("const said = async (id: string) => (await readBotTranscript(paths, id)).map(turn => turn.text)\nexpect((await said(bot)).slice(1)).toEqual(['세 시예요.'])")).toEqual([2])
  expect(once("await expect.poll(() => room(paths, bot)).toEqual(['나>몇 시야?'])")).toEqual([])
  expect(once("expect(await room(paths, bot)).not.toContain('세 시예요.')\nexpect(await room(paths, bot)).toEqual([])")).toEqual([])
})
