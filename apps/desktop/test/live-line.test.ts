import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readsKorean } from '../src/shared/reads-korean.js'

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))
const { BotMessages } = await import('../src/renderer/src/components/BotMessages.js')
const { createBotThreads } = await import('../src/renderer/src/lib/botThreads.js')
const { activityLabel, stepLabel } = await import('../src/renderer/src/lib/pendingStatus.js')
const { threadT } = await import('../src/renderer/src/lib/threadLang.js')

const inventory = JSON.parse(readFileSync(new URL('fixtures/prompt-inventory.json', import.meta.url), 'utf8')) as Record<string, unknown>
const tools = Object.keys(inventory).filter(key => /^tool\.[a-z_]+$/.test(key)).map(key => key.slice('tool.'.length))
const labels = (lang: 'ko' | 'en', line: string) => activityLabel(threadT(lang), [line])

describe('the one live line', () => {
  it('has its own label for every tool on either menu, in both languages, so a new tool cannot ship as a bare working word', () => {
    expect(tools.length).toBeGreaterThan(80)
    const missing = tools.flatMap(name => (['ko', 'en'] as const).filter(lang => labels(lang, `${name}: 서귀포 오일장`) === threadT(lang)('bots.working')).map(lang => `${lang}:${name}`))
    expect(missing).toEqual([])
    for (const name of tools) expect(readsKorean(labels('ko', `${name}: 서귀포 오일장`)), name).toBe(true)
  })

  it('carries no raw arguments, vendor names or memory wording', () => {
    for (const lang of ['ko', 'en'] as const) {
      for (const line of ['scroll: down 640', 'press_point: 412,388', 'outage: ChatGPT', 'Bash: rm -rf ./build && make', 'Grep: TODO_SECRET', 'search_memory: 지난달 회의']) {
        expect(labels(lang, line), line).not.toMatch(/640|412|388|ChatGPT|rm -rf|TODO_SECRET|지난달 회의|메모리|memory/i)
      }
    }
  })

  it('never shows a sentence the bot wrote between tools, only the catalog label of a step', () => {
    expect(stepLabel(threadT('ko'), 'said: 제주 항공권 가격부터 볼게요.')).toBe('일하는 중')
    expect(stepLabel(threadT('ko'), 'search_web: ')).toBe('검색하는 중')
    expect(stepLabel(threadT('en'), 'search_web: ')).toBe('Searching the web')
  })

  it('says who is typing once a tool has answered and the model is on its next step, never the tool that already finished, and keeps one span while the label changes', () => {
    const store = createBotThreads(), id = 'bot-port', channel = `bot-${id}`
    const draw = () => { const thread = store.thread(id); return renderToStaticMarkup(createElement(BotMessages, { messages: thread.messages, self: { id, name: '파도' }, busy: thread.busy, workLines: thread.workLines, awaitingModel: !!thread.awaitingModel })) }
    const shown = () => [...draw().matchAll(/data-testid="activity-label">([^<]*)</g)].map(match => match[1])
    store.begin(id, '서귀포 오일장 언제 열려?')
    store.handleEvent({ type: 'bot:step', channel, line: 'search_web: 서귀포 오일장 날짜' })
    expect(shown()).toEqual(['“서귀포 오일장 날짜” 검색하는 중'])
    store.handleEvent({ type: 'bot:observed', channel })
    expect(shown()).toEqual(['파도가 입력하고 있어요'])
    store.handleEvent({ type: 'bot:step', channel, line: 'open_page: https://www.seogwipo.example/market' })
    expect(shown()).toEqual(['“seogwipo.example” 여는 중'])
  })

  it('gives a group member its own steps under its name while another member is quiet', () => {
    const store = createBotThreads(), room = 'grp-harbor', mates = [{ id: 'bot-gull', name: '갈매기' }, { id: 'bot-crab', name: '게' }]
    const draw = () => { const thread = store.thread(room); return renderToStaticMarkup(createElement(BotMessages, { messages: thread.messages, self: { id: room, name: '항구' }, busy: thread.busy, workLines: thread.workLines, speakers: thread.speakers ?? {} })) }
    const shown = () => [...draw().matchAll(/data-testid="activity-label">([^<]*)</g)].map(match => match[1])
    store.load(room, [{ role: 'user', text: '이번 주 물때 알려줘' }])
    for (const mate of mates) {
      store.handleEvent({ type: 'chat:token', channel: `bot-${room}@${mate.id}`, by: mate, text: `${mate.name}도 볼게요.` })
      store.handleEvent({ type: 'chat:token', channel: `bot-${room}@${mate.id}`, by: mate, text: '', reset: true })
    }
    store.handleEvent({ type: 'bot:step', channel: `bot-${room}@${mates[0]!.id}`, line: 'search_web: 이번 주 물때표' })
    expect(shown()).toEqual(['“이번 주 물때표” 검색하는 중', '게가 입력하고 있어요'])
    store.handleEvent({ type: 'bot:observed', channel: `bot-${room}@${mates[0]!.id}` })
    expect(shown()).toEqual(['갈매기가 입력하고 있어요', '게가 입력하고 있어요'])
    store.handleEvent({ type: 'chat:done', channel: `bot-${room}@${mates[0]!.id}`, by: mates[0], text: '이번 주 사리는 목요일이에요.' })
    expect(store.thread(room).speakers?.[mates[0]!.id]).toBeUndefined()
  })
})
