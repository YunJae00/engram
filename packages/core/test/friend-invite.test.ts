import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { codeLink, fingerprint, invitesIn, makeCode, makeLink, newToken, readInvite, shownCode, type LinkBody } from '../src/index.js'

const NOW = new Date('2027-03-04T05:06:07Z')
const KEY = Buffer.alloc(32, 9).toString('base64url')
const inMinutes = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString().replace(/\.\d+Z$/, '.000Z')
const body = (over: Partial<Omit<LinkBody, 'v' | 'key'>> = {}): Omit<LinkBody, 'v' | 'key'> => ({ kind: 'invite', person: '해솔', bot: '마루', token: newToken(), expires: inMinutes(30), wire: randomBytes(70).toString('base64url'), ...over })

function seeded(seed: number): () => number {
  let state = seed
  return () => { state = (state * 1_103_515_245 + 12_345) % 2 ** 31; return state / 2 ** 31 }
}

it('the same invite reads the same from a scanned picture, the bare code, the link, and a message with chatter around it', () => {
  const made = body(), code = makeCode({ key: KEY }, made), link = codeLink(code)
  const wrapped = `${code.slice(0, 50)}\n${code.slice(50)}`
  const forms = [
    link,
    code,
    `  ${link}\n`,
    `안녕하세요! 지난주에 말한 그 초대예요\n\n${code}.\n\n받으면 알려 주세요 :)`,
    `Here is the invite from the shared sheet (${code}) — add me when you can!`,
    `여기요:\n${wrapped}\n잘 부탁해요`,
    `link → ${link}!`,
  ]
  const read = forms.map(text => readInvite(text, NOW))
  for (const one of read) expect(one).toEqual({ v: 2, form: 1, kind: 'invite', person: '해솔', bot: '마루', key: KEY, token: made.token, expires: made.expires, wire: made.wire, id: fingerprint(KEY) })
  expect(shownCode(link)).toBe(code)
  expect(code).toMatch(/^OP0[1-9A-HJ-NP-Za-km-z]+0$/)
  expect(code.length).toBeLessThan(260)
})

it('five hundred random invites read back exactly, and any slipped, dropped or cut character is refused as damaged', () => {
  const next = seeded(20_271_204)
  const pick = <T>(all: readonly T[]) => all[Math.floor(next() * all.length)]!
  const names = ['', '가람', 'Ölüdeniz', '🌊파도🌊', '세 단어 이름', 'a'.repeat(40), '\u{1F600}'.repeat(40)]
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  for (let n = 0; n < 500; n += 1) {
    const kind = next() < 0.5 ? 'invite' as const : 'reply' as const
    const addresses = 1 + Math.floor(next() * 3), v6 = next() < 0.3
    const wire = next() < 0.8 ? randomBytes(32 + 30 + addresses * (v6 ? 18 : 6)).toString('base64url') : JSON.stringify({ token: 'x', at: ['10.156.0.7'] })
    const made = body({ kind, person: pick(names), bot: pick(names), wire, expires: inMinutes(1 + Math.floor(next() * 60)) })
    const key = randomBytes(32).toString('base64url'), code = makeCode({ key }, made)
    expect(readInvite(code, NOW)).toEqual({ ...made, v: 2, form: 1, key, id: fingerprint(key) })
    const at = 3 + Math.floor(next() * (code.length - 3))
    const swap = pick([...alphabet].filter(char => char !== code[at]))
    for (const slip of [code.slice(0, at) + swap + code.slice(at + 1), code.slice(0, at) + code.slice(at + 1), code.slice(0, at)]) {
      expect(readInvite(slip, NOW)).toMatchObject({ reason: 'damaged' })
    }
  }
})

it('each reason the text alone decides is named on its own', () => {
  const code = makeCode({ key: KEY }, body({ expires: inMinutes(5) }))
  expect(readInvite(code, new Date(NOW.getTime() + 6 * 60_000))).toMatchObject({ reason: 'expired' })
  expect(readInvite(`${code.slice(0, 40)} 나머지는 내일 보낼게요`, NOW)).toMatchObject({ reason: 'damaged' })
  expect(readInvite('내일 회의는 3시예요. 자료는 공유 폴더에 있어요.', NOW)).toMatchObject({ reason: 'not_invite' })
  expect(readInvite('', NOW)).toMatchObject({ reason: 'not_invite' })
})

it('a broken copy next to a whole one is skipped, and the whole one is read', () => {
  const made = body(), code = makeCode({ key: KEY }, made)
  expect(readInvite(`${code.slice(0, 30)}\n앗 잘렸네요, 다시 보낼게요\n${code}`, NOW)).toMatchObject({ token: made.token })
  expect(invitesIn(`첫 줄\n${code}\n끝`)).toEqual([code])
})

it('a version 2 link made by the older app still opens, and the reply to it is again a version 2 link', () => {
  const pinned = 'openus://friend/WzIsImkiLCLsp4DsnYAiLCLrsJTrnowiLCJDUWtKQ1FrSkNRa0pDUWtKQ1FrSkNRa0pDUWtKQ1FrSkNRa0pDUWtKQ1FrIiwiQVFJREJBVUdCd2dKIiw0MTAyNDQ0ODAwXQp7InUiOiJhYmNkIiwicCI6InBxcnN0dXZ3eHl6MDEyMzQ1Njc4OWFiIiwiZiI6IkJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2M9IiwicyI6ImFjdHBhc3MiLCJjIjpbWyIxMC4xNTYuMy40Iiw0NzgwMF1dfQ.X5gEQg'
  const read = readInvite(`이 링크로 들어와 줘 ${pinned}`, NOW)
  expect(read).toMatchObject({ v: 2, kind: 'invite', person: '지은', bot: '바람', key: KEY, token: 'AQIDBAUGBwgJ', expires: '2100-01-01T00:00:00.000Z' })
  expect(read).not.toHaveProperty('form')
  expect(makeLink({ key: KEY }, { kind: 'invite', person: '지은', bot: '바람', token: 'AQIDBAUGBwgJ', expires: '2100-01-01T00:00:00.000Z', wire: (read as LinkBody).wire })).toBe(pinned)
})
