import { describe, expect, it } from 'vitest'
import type { AgentLoopStep, AgentTool } from '../src/agent-loop.js'
import { ALWAYS_ON_MENU, pickTools } from '../src/agent-prompt.js'

function tool(name: string): AgentTool {
  return { name, effect: 'read', description: `Use ${name}`, argsSchema: { type: 'object', properties: {} }, run: async () => 'ok' }
}
const base = ['search_memory', 'read_note', 'find_procedure', 'propose_note', 'open_page', 'search_web', 'ask_person', 'list_apps', 'open_app', 'list_windows', 'app_read', 'app_text', 'read_desktop', 'look_desktop', 'desktop_action'].map(tool)
const all = [...base, ...ALWAYS_ON_MENU.map(tool)]
const names = (tools: AgentTool[], steps: AgentLoopStep[]): string[] => pickTools(tools, steps).map(one => one.name)
const states: [string, AgentLoopStep[]][] = [
  ['an opening step list', []],
  ['after a list_apps step', [{ tool: 'list_apps', args: {}, observation: 'Calculator, Notes' }]],
  ['after a search_memory step that found nothing', [{ tool: 'search_memory', args: { query: 'ferry' }, observation: 'nothing in the vault for that' }]],
]

describe('fallback menu', () => {
  for (const [label, steps] of states)
    it(`${label}: keeps the state-routed five and appends every always-on tool, at most 18`, () => {
      const menu = names(all, steps)
      for (const name of ALWAYS_ON_MENU) expect(menu).toContain(name)
      expect(menu.length).toBeLessThanOrEqual(18)
      expect(menu.slice(0, 5)).toEqual(names(base, steps).slice(0, 5))
    })

  it('appends only the always-on tools that are supplied', () => {
    const menu = names([...base, tool('system_volume')], [])
    expect(menu).toContain('system_volume')
    for (const name of ALWAYS_ON_MENU.filter(one => one !== 'system_volume')) expect(menu).not.toContain(name)
  })

  it('is never given the person\'s words', () => {
    expect(pickTools.length).toBe(2)
  })
})
