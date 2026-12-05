import { describe, expect, it } from 'vitest'
import type { Engine, EngineCwd, EngineJobInput } from 'core'
import { TITLE_SCHEMA, tidyTitle, titleFor, titlePrompt } from '../src/main/bot-title.js'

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
