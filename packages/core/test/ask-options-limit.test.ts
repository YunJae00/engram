import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanOptions, DECISION_BUTTON_LIMIT, formatAsk, parseAsk, presentAsk } from '../src/ask.js'
import { botTools } from '../src/bot-tools.js'
import { createBot, readBotTranscript } from '../src/bots.js'
import { teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const six = ['하늘', '도담', '여름', '나무', '이슬', '바람']

describe('no count drops an offered option, and history keeps everything that was offered', () => {
  it('keeps every string at every count and length, including repeated and empty labels', () => {
    for (let count = 0; count <= 12; count++) for (let length = 0; length <= 200; length++) {
      const candidates = Array.from({ length: count }, (_, index) => index % 2 ? ' x '.repeat(length) : 'x'.repeat(length))
      const shown = presentAsk('어느 답이 좋아요?', candidates)
      expect(cleanOptions(candidates)).toEqual(candidates)
      expect(shown.options).toEqual(candidates.slice(0, DECISION_BUTTON_LIMIT))
      expect(shown.question).toBe(candidates.length > DECISION_BUTTON_LIMIT ? `어느 답이 좋아요?\n\n${candidates.slice(DECISION_BUTTON_LIMIT).map(one => `- ${one}`).join('\n')}` : '어느 답이 좋아요?')
    }
  })

  it('pins the original when-to-ask wording', () => {
    const source = botTools.toString()
    expect(source).toContain('Ask the person something only they can answer; options holds up to four short answers.')
  })

  it('every producer yields all six names or answers', async () => {
    const paths = await initVault(await tmpVaultRoot('ask-limit'), { git: false })
    await createBot(paths, { name: '본부' })
    await teamTool(paths, () => {}).run({ add: six.map(name => ({ name, role: '정원사' })) }, { task: '' })
    const ask = botTools({ paths, retrieve: async () => [] }).find(tool => tool.name === 'ask_person')!
    const who = parseAsk(await ask.run({ question: '누가 물 줄까요?', who: true }, { task: '' }))
    const own = parseAsk(await ask.run({ question: '언제 줄까요?', options: six }, { task: '' }))
    expect(who).toEqual(presentAsk('누가 물 줄까요?', six))
    expect(own).toEqual(presentAsk('언제 줄까요?', six))
  })

  it('stored turns read back with every option they were stored with', async () => {
    const paths = await initVault(await tmpVaultRoot('ask-history'), { git: false })
    const room = await createBot(paths, { name: '화원' })
    await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
    await writeFile(join(paths.cache, 'bot-chats', `${room.id}.jsonl`), [
      { role: 'assistant', text: '누가 물 줄까요?', at: 'a', options: six },
      { role: 'assistant', text: formatAsk('누가 물 줄까요?', six), at: 'b' },
      { role: 'assistant', text: `ASK: 누가 물 줄까요?\nOPTIONS: ${JSON.stringify(six)}`, at: 'c' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    expect((await readBotTranscript(paths, room.id)).map(turn => turn.options)).toEqual([six, six.slice(0, DECISION_BUTTON_LIMIT), six.slice(0, DECISION_BUTTON_LIMIT)])
  })
})
