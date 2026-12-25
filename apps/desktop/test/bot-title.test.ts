import { describe, expect, it } from 'vitest'
import { calendarLine, memberTask, titleFromMessage, type Engine, type EngineCwd, type EngineJobInput } from 'core'
import { TITLE_SCHEMA, tidyTitle, titleFor, titlePrompt, titleWords } from '../src/main/bot-title.js'
import type { PeerTurn } from '../src/main/task-runner.js'

describe('a conversation title is the title field of the reply', () => {
  it('reads the field and strips quotes and a full stop', () => {
    expect(tidyTitle('{"title":"\\"Water on Coupang\\""}')).toBe('Water on Coupang')
    expect(tidyTitle('{"title":"Weekly time report."}')).toBe('Weekly time report')
    expect(tidyTitle('{"title":"  쿠팡 생수 확인  "}')).toBe('쿠팡 생수 확인')
    expect(tidyTitle('{"title":"Wochenbericht Zeiterfassung"}')).toBe('Wochenbericht Zeiterfassung')
    expect(tidyTitle('{"title":"Title: Weekly time report"}')).toBe('Title: Weekly time report')
  })

  it('gives nothing back for a reply that is not the field', () => {
    for (const raw of ['', 'Water on Coupang', '{"title":""}', '{"title":"\\"\\"\\""}', '{"name":"Water"}', '{"title":7}', '{"title":"a\\nb"}', '{"title":"This conversation is about checking which bottled water is on offer today"}', ['```json', '{"title":"Water"}', '```'].join('\n')])
      expect(tidyTitle(raw), raw).toBeNull()
  })

  it('asks through the schema and reads the field the engine returns', async () => {
    const jobs: EngineJobInput[] = []
    const saying = (event: Record<string, unknown>) => ({ id: 'scripted', async *run(job: EngineJobInput) { jobs.push(job); yield event } }) as unknown as Engine
    expect(await titleFor(saying({ type: 'result', text: '{"title":"쿠팡 생수 확인"}' }), process.cwd() as EngineCwd, '생수 가격 봐줘', '확인했어요.')).toBe('쿠팡 생수 확인')
    expect(jobs[0]).toMatchObject({ jsonSchema: TITLE_SCHEMA, prompt: titlePrompt('생수 가격 봐줘', '확인했어요.') })
    expect(await titleFor(saying({ type: 'error', message: 'x' }), process.cwd() as EngineCwd, '생수 가격 봐줘', '확인했어요.')).toBeNull()
  })
})

describe('the words a title is made from', () => {
  const brief = '강릉 바다 열차 2월 시간표 알아봐 줘'
  const part = { brief }
  const assembled = memberTask(part, '2월 강릉 여행 계획 짜 줘')
  const peer = { at: 'j1/p1', from: { id: 'b0', name: '오픈어스' }, part, goal: '2월 강릉 여행 계획 짜 줘', language: 'Korean', board: '', window: 0, hop: 1 } satisfies PeerTurn

  it('a request another bot handed over is titled from its stored brief, never from the text assembled for the model', () => {
    expect(assembled.startsWith(calendarLine())).toBe(true)
    expect(titleFromMessage(assembled)).toContain('calendar')
    const words = titleWords({ message: assembled }, { peer })
    expect(words).toBe(brief)
    expect(titleFromMessage(words!)).toBe('강릉 바다 열차 2월 시간표 알아봐 줘')
    expect(words).not.toContain('calendar')
    expect(words).not.toContain('The whole ask')
  })

  it('the person\'s own message in the bot\'s room is used as typed, and a turn the app starts by itself or a turn in a group room gives no title', () => {
    expect(titleWords({ message: '베란다 화분 물 주는 날 정해줘' })).toBe('베란다 화분 물 주는 날 정해줘')
    expect(titleWords({ message: 'Continue the unfinished part.' }, { quiet: true })).toBeUndefined()
    expect(titleWords({ message: '다들 점심 뭐 먹을래?' }, { room: { id: 'room-1' } })).toBeUndefined()
  })
})
