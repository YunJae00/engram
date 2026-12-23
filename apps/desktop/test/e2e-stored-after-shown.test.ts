import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const ONCE = /\bexpect\(\(*await [\w.]+\((?:\w+\.)?paths\b/
const POLLED = /\bexpect\.poll\(.*\bpaths\b/
const ENDED = /^\s*expect\(\(*await visibleRows\(.*·끝냈어요/
const WAITED = /^\s*await expect\b/
const words = (line: string): string[] => [...line.matchAll(/'((?:[^'\\]|\\.)+)'/g)].map(found => found[1]!.replace(/^[가-힣]+:/, '')).filter(text => /[가-힣]/.test(text) && text.length > 4)

function racing(text: string): number[] {
  let shown = new Set<string>(), stored = '', before = ''
  return text.split('\n').flatMap((line, i) => {
    if (/^test[(.]/.test(line)) { shown = new Set(); stored = ''; before = '' }
    if (ENDED.test(line)) return /끝냈어요|'done'/.test(before) ? [] : [i + 1]
    before += line
    if (POLLED.test(line)) stored += line
    else if (ONCE.test(line)) return ['\'done\'', ...shown].some(one => line.includes(one) && !stored.includes(one)) ? [i + 1] : []
    else if (WAITED.test(line)) for (const one of words(line)) shown.add(one)
    return []
  })
}

test('a spec never compares stored words or a job\'s end once right after they were shown: words are shown as they are written and stored when the reply ends', () => {
  const dir = new URL('../e2e/', import.meta.url)
  expect(readdirSync(dir).filter(name => name.endsWith('.spec.ts')).flatMap(name => racing(readFileSync(new URL(name, dir), 'utf8')).map(line => `${name}:${line}`))).toEqual([])
})

test('the rule takes a waiting comparison, a second look after one, and words that were never on screen', () => {
  const seen = 'test(\'a\', async () => {\n  await expect(page.getByText(\'우산 챙기세요.\')).toBeVisible()\n'
  const rows = 'test(\'a\', async () => {\n  await expect.poll(() => visibleRows(page)).toEqual([\'봇:우산 챙기세요.\'])\n'
  const once = '  expect((await lines(world.paths, id)).slice(-1)).toEqual([\'미르>우산 챙기세요.\'])'
  const waits = '  await expect.poll(async () => (await lines(world.paths, id)).slice(-1)).toEqual([\'미르>우산 챙기세요.\'])'
  expect(racing(`${seen}${once}`)).toEqual([3])
  expect(racing(`${rows}${once}`)).toEqual([3])
  expect(racing(`${seen}  expect((await jobs(world.paths, bot))[0]).toMatchObject({ state: 'done' })`)).toEqual([3])
  expect(racing(`${seen}  expect(await visibleRows(page)).toEqual(['항목:미르·끝냈어요', '봇:우산 챙기세요.'])`)).toEqual([3])
  expect(racing(`${seen}  await expect(marker).toHaveText('끝냈어요')\n  expect(await visibleRows(page)).toEqual(['항목:미르·끝냈어요'])`)).toEqual([])
  expect(racing(`${seen}${waits}\n${once}`)).toEqual([])
  expect(racing(`${seen}  expect(await room(world.paths, other)).toEqual([])`)).toEqual([])
  expect(racing(`${seen}})\ntest('b', async () => {\n${once}`)).toEqual([])
})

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
