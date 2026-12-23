import { expect, test } from 'vitest'
import { appendBotTurn, readBotTranscript } from '../src/bots.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const at = (second: number): string => new Date(Date.UTC(2026, 11, 20, 3, 0, second)).toISOString()

test('a row stored once its words were drawn goes back to where its words began, ahead of what came after them, never above its own later rows, and nothing older moves', async () => {
  const paths = await initVault(await tmpVaultRoot('drawn-turn'), { git: false })
  await appendBotTurn(paths, 'room', { role: 'user', text: '주말에 등산 갈 사람?', at: at(1) })
  await appendBotTurn(paths, 'room', { role: 'assistant', text: '저요.', at: at(2), by: { id: 'b', name: '보라' } })
  await appendBotTurn(paths, 'room', { role: 'user', text: '아 근데 비 온대', at: at(6) })
  await appendBotTurn(paths, 'room', { role: 'assistant', text: '그럼 실내 클라이밍 어때요?', at: at(7), by: { id: 'c', name: '초록' } })
  expect(await appendBotTurn(paths, 'room', { role: 'assistant', text: '일요일 오후 관악산 코스가 좋아요.', at: at(4), by: { id: 'a', name: '아라' } })).toBe(true)
  expect((await readBotTranscript(paths, 'room')).map(turn => turn.text)).toEqual(['주말에 등산 갈 사람?', '저요.', '일요일 오후 관악산 코스가 좋아요.', '아 근데 비 온대', '그럼 실내 클라이밍 어때요?'])
  await appendBotTurn(paths, 'room', { role: 'assistant', text: '우비 챙길게요.', at: at(9), by: { id: 'b', name: '보라' } })
  expect((await readBotTranscript(paths, 'room')).map(turn => turn.text).at(-1)).toBe('우비 챙길게요.')
  expect(await appendBotTurn(paths, 'room', { role: 'assistant', text: '우비 챙길게요.', at: at(3), key: 'k1', by: { id: 'b', name: '보라' } })).toBe(true)
  expect(await appendBotTurn(paths, 'room', { role: 'assistant', text: '우비 챙길게요.', at: at(3), key: 'k1', by: { id: 'b', name: '보라' } })).toBe(false)
  expect((await readBotTranscript(paths, 'room')).map(turn => turn.text)).toEqual(['주말에 등산 갈 사람?', '저요.', '일요일 오후 관악산 코스가 좋아요.', '아 근데 비 온대', '그럼 실내 클라이밍 어때요?', '우비 챙길게요.', '우비 챙길게요.'])
})
