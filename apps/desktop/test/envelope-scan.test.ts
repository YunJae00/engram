import { expect, it } from 'vitest'
import { repoSources } from './helpers/repo.js'

const SCANNED = ['apps/desktop/src/main', 'apps/desktop/src/shared', 'packages/core/src']
const QUEUES = ['packages/core/src/friend-exchange.ts', 'packages/core/src/friend-inbox.ts']
const ANSWERING = 'apps/desktop/src/main/friend-answer.ts'
const BUILDS = /\bkind:\s*'(ask|answer)'/

function strays(read: (file: string, text: string) => string = (_, text) => text): string[] {
  return repoSources(SCANNED).filter(([file]) => !file.endsWith('.test.ts')).flatMap(([file, text]) => {
    const lines = read(file, text).split('\n')
    const built = QUEUES.includes(file) ? [] : lines.flatMap((line, at) => BUILDS.test(line) ? [`${file}:${at + 1} builds a question or answer envelope`] : [])
    if (file !== ANSWERING) return built
    const owner = lines.findIndex(line => /^\s*const run = \(entry: InboxEntry\b/.test(line))
    const stepped = lines.flatMap((line, at) => /(?<!function )\banswerFriend\(/.test(line) && at !== owner ? [`${file}:${at + 1} starts an answer step outside the inbox run`] : [])
    const unwritten = lines.flatMap((line, at) => /\brun\(entry\b/.test(line) && at !== owner && !lines.slice(Math.max(0, at - 3), at + 1).some(one => /\b(keepInbox|readInbox)\(/.test(one)) ? [`${file}:${at + 1} runs an entry not read from or written to the inbox`] : [])
    return [...built, ...stepped, ...unwritten]
  })
}

it('a question or answer envelope is built only by the outbox and the inbox, and every answer step runs on an entry the inbox holds', () => {
  expect(strays()).toEqual([])
})

it('a planted envelope built elsewhere, an answer step started outside the inbox run, and a run on an entry the inbox never saw are each caught', () => {
  const planted = (file: string, text: string) => file.endsWith('main/rooms.ts') ? 'const out = { to, kind: \'answer\', body }' : file === ANSWERING ? `${text}\nconst sneak = () => answerFriend(id, '', question, () => {}, [])\nconst skip = (entry: InboxEntry) => void run(entry, deps.told, [])` : text
  expect(strays(planted)).toEqual([
    expect.stringMatching(/^apps\/desktop\/src\/main\/friend-answer\.ts:\d+ starts an answer step outside the inbox run$/),
    expect.stringMatching(/^apps\/desktop\/src\/main\/friend-answer\.ts:\d+ runs an entry not read from or written to the inbox$/),
    'apps/desktop/src/main/rooms.ts:1 builds a question or answer envelope',
  ])
})
