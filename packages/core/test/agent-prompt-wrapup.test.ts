import { describe, expect, it } from 'vitest'
import type { AgentTool } from '../src/agent-loop.js'
import { wrapUpPrompt } from '../src/agent-prompt.js'

const tool = (name: string): AgentTool => ({ name, description: 'd', argsSchema: { type: 'object' }, run: async () => '' }) as unknown as AgentTool

describe('desktop wrap-up', () => {
  it('an unfinished app step reaches the wrap-up as the outcome facts under Done so far, with no host-written sentence or rule about them', () => {
    const steps = [{ tool: 'desktop_action', args: { kind: 'type', text: 'draft' }, observation: '{"outcome":{"done":false,"stillMoving":true,"reason":"the window was still changing, so it is not confirmed"}}' }]
    const text = wrapUpPrompt('put the draft into the notes app', [tool('read_desktop'), tool('desktop_action')], steps as never)
    expect(text).toContain('"stillMoving":true')
    expect(text).toContain('say plainly what is missing')
    for (const gone of ['했어', 'outcome.summary', 'outcome.done is true']) expect(text).not.toContain(gone)
  })

  it('a wrap-up with app tools adds no desktop line: only the ability row differs from one without them', () => {
    const lines = (text: string) => text.split('\n')
    const desk = lines(wrapUpPrompt('summarize the timetable page', [tool('open_page'), tool('app_read')], []))
    const web = lines(wrapUpPrompt('summarize the timetable page', [tool('open_page')], []))
    expect(desk.filter(line => !web.includes(line))).toEqual([expect.stringContaining('work in the apps on this computer')])
    expect(desk).toHaveLength(web.length)
  })
})
