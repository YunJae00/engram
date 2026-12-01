import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { allowedToolNames, PRELOADED_TOOLS_MAX, shapeOf } from '../src/main/engine-claude-tools.js'
import { fileWorkTools, workbookTool } from 'core'

describe('the comet tools in the runtime\'s shape', () => {
  it('keeps arithmetic operands numeric or explicit prior-result references', () => {
    const tool = fileWorkTools({ directory: 'unused', approveRead: async () => false }).find(tool => tool.name === 'work_calculate')!
    const schema = z.object(shapeOf(tool.argsSchema))
    const calculation = { id: 'total', operation: 'sum', values: [2, { ref: 'prior' }] }
    expect(schema.safeParse({ calculations: [calculation] }).success).toBe(true)
    for (const values of [['2+2'], [{ ref: 'prior', code: 'run' }], [null]]) {
      expect(schema.safeParse({ calculations: [{ ...calculation, values }] }).success).toBe(false)
    }
  })
  it('preserves workbook cell alternatives instead of sending unconstrained unknown cells', () => {
    const schema = z.object(shapeOf(workbookTool('unused').argsSchema))
    const base = { name: 'output.xlsx', sheet: 'Data' }
    expect(schema.safeParse({ ...base, rows: [['text', 2, true, null, { formula: 'B1*2' }]] }).success).toBe(true)
    for (const value of [{ arbitrary: 'not a cell' }, ['nested'], { formula: 'A1', extra: true }]) {
      expect(schema.safeParse({ ...base, rows: [[value]] }).success).toBe(false)
    }
  })
  it('translates the argument schemas the tools actually use', () => {
    const shape = shapeOf({
      type: 'object',
      properties: {
        query: { type: 'string' },
        options: { type: 'array', items: { type: 'string' }, maxItems: 4 },
        slots: { type: 'object', additionalProperties: { type: 'string' } },
        count: { type: 'integer' },
      },
      required: ['query'],
    })
    const parsed = z.object(shape).parse({ query: 'deploys', options: ['a'], slots: { entry: 'x' }, count: 2 })
    expect(parsed).toEqual({ query: 'deploys', options: ['a'], slots: { entry: 'x' }, count: 2 })
    expect(() => z.object(shape).parse({ options: ['a'] })).toThrow()
    expect(z.object(shape).parse({ query: 'q' })).toEqual({ query: 'q' })
  })

  it('allows only the offered server tools, and schema discovery only for a menu too large to preload', () => {
    const tool = (name: string) => ({ name, description: '', argsSchema: {}, run: async () => '' })
    expect(allowedToolNames([tool('search_memory')])).toEqual(['mcp__engram__search_memory'])
    expect(allowedToolNames([])).toEqual([])
    const many = Array.from({ length: PRELOADED_TOOLS_MAX + 1 }, (_, i) => tool(`shelf_${i}`))
    expect(allowedToolNames(many)[0]).toBe('ToolSearch')
    expect(allowedToolNames(many.slice(1))).not.toContain('ToolSearch')
  })

  it('preserves nested limits so planning and execution receive the same constraints', () => {
    const schema = z.object(shapeOf({ properties: {
      items: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'object', additionalProperties: false, required: ['color', 'size'], properties: {
        color: { type: 'string', pattern: '^[0-9A-F]{6}$', maxLength: 6 },
        size: { type: 'integer', minimum: 8, maximum: 120 },
      } } },
    } }))
    expect(schema.parse({ items: [{ color: '112233', size: 20 }] })).toBeTruthy()
    for (const items of [[], [{ color: '#112233', size: 20 }], [{ color: '112233', size: 7 }], [{ color: '112233', size: 20.5 }], [{ color: '112233', size: 20, script: 'run' }]]) {
      expect(schema.safeParse({ items }).success).toBe(false)
    }
  })
})
