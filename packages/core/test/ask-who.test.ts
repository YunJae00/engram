import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseAsk, formatAsk } from '../src/ask.js'
import { botTools } from '../src/bot-tools.js'
import { createBot, readBotTranscript } from '../src/bots.js'
import { teamTool } from '../src/team-tools.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

async function crew(names: string[]) {
  const paths = await initVault(await tmpVaultRoot('ask-who'), { git: false })
  await createBot(paths, { name: '본부' })
  if (names.length) await teamTool(paths, () => {}).run({ add: names.map(name => ({ name, role: '배송 기사' })) }, { task: '' })
  const ask = botTools({ paths, retrieve: async () => [] }).find(tool => tool.name === 'ask_person')!
  return { paths, ask: (args: Record<string, unknown>) => ask.run(args, { task: '' }) }
}

describe('ask_person who', () => {
  it('fills the options with the team\'s names in roster order, whatever options the model sent', async () => {
    const { ask } = await crew(['한결', '새솔', '보람'])
    expect(parseAsk(await ask({ question: '누구한테 맡길까요?', who: true, options: ['아무나', '없는사람'] }))).toEqual({ question: '누구한테 맡길까요?', options: ['한결', '새솔', '보람'] })
  })

  it('asks nothing with fewer than two teammates, and asks with no options past six', async () => {
    const one = await crew(['한결'])
    const refused = await one.ask({ question: '누구한테 맡길까요?', who: true })
    expect(parseAsk(refused)).toBeNull()
    expect(refused).not.toMatch(/\p{Script=Hangul}/u)
    const seven = await crew(['가온', '나래', '다솜', '라온', '마루', '바다', '사랑'])
    expect(parseAsk(await seven.ask({ question: '누구한테 맡길까요?', who: true }))).toEqual({ question: '누구한테 맡길까요?', options: [] })
  })

  it('keeps the model\'s own options in an English room as written', () => {
    expect(parseAsk(formatAsk('Morning or evening delivery?', ['Morning', 'Evening']))).toEqual({ question: 'Morning or evening delivery?', options: ['Morning', 'Evening'] })
  })

  it('a stored question with a bad options value still reads, without it', async () => {
    const { paths } = await crew([])
    const room = await createBot(paths, { name: '꽃집' })
    await mkdir(join(paths.cache, 'bot-chats'), { recursive: true })
    await writeFile(join(paths.cache, 'bot-chats', `${room.id}.jsonl`), `${JSON.stringify({ role: 'assistant', text: '언제 보낼까요?', at: 'a', options: 'x' })}\n${JSON.stringify({ role: 'assistant', text: '언제 보낼까요?', at: 'b', options: ['오전', '오후'] })}\n`)
    expect(await readBotTranscript(paths, room.id)).toEqual([{ id: 'r0', role: 'assistant', text: '언제 보낼까요?', at: 'a' }, { id: 'r1', role: 'assistant', text: '언제 보낼까요?', at: 'b', options: ['오전', '오후'] }])
  })
})
