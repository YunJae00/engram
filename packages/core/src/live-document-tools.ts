import type { AgentTool, AgentToolContext } from './agent-loop.js'
import { validateWorkbookFormula } from './file-workbook.js'
import { carriesSecret, secretsIn } from './secrets.js'
import { liveDocumentCompose } from './live-document-compose.js'

export function liveDocumentTools(run: (method: 'documentRead' | 'documentEdit' | 'documentCompose', args: Record<string, unknown>, context: AgentToolContext) => Promise<string>): AgentTool[] {
  const text = { type: 'string', maxLength: 8000 }
  return [{
    name: 'read_live_document', effect: 'read', acts: false, buildOnly: true,
    description: 'Read the document open in Word, PowerPoint or Excel on Windows, unsaved edits included. Returns its blocks with IDs and a snapshot for editing.',
    argsSchema: { type: 'object', additionalProperties: false, properties: { app: { type: 'string', maxLength: 80 }, range: { type: 'string', maxLength: 24 }, slide: { type: 'integer', minimum: 1, maximum: 10000 }, offset: { type: 'integer', minimum: 0, maximum: 100000 } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (Object.keys(args).some(key => !['app', 'range', 'slide', 'offset'].includes(key))) throw new Error('Unsupported live-document read argument.')
      if ('app' in args && (typeof args['app'] !== 'string' || !args['app'].trim() || args['app'].length > 80)) throw new Error('Choose an observed window title.')
      if ('range' in args && (typeof args['range'] !== 'string' || !/^[A-Z]{1,3}[1-9][0-9]{0,6}(?::[A-Z]{1,3}[1-9][0-9]{0,6})?$/.test(args['range']))) throw new Error('Use a local A1 range, without workbook or sheet references.')
      for (const [key, min, max] of [['slide', 1, 10000], ['offset', 0, 100000]] as const) if (key in args && (!Number.isInteger(args[key]) || Number(args[key]) < min || Number(args[key]) > max)) throw new Error(`Invalid ${key}.`)
      return run('documentRead', args, context)
    },
  }, {
    name: 'edit_live_document', effect: 'act', acts: true,
    description: 'Replace text in up to 100 blocks of the open document, by block ID and snapshot from its last read. All are checked first; a block that changed since the read is refused. Returns what changed.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['snapshot', 'edits'], properties: {
      snapshot: { type: 'string', pattern: '^[a-f0-9]{32}$' },
      edits: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['id', 'expected', 'before', 'after'], properties: { id: { type: 'string', pattern: '^b[0-9]{1,6}$' }, expected: text, before: text, after: text } } },
    } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (Object.keys(args).some(key => !['snapshot', 'edits'].includes(key)) || typeof args['snapshot'] !== 'string' || !/^[a-f0-9]{32}$/.test(args['snapshot']) || !Array.isArray(args['edits']) || !args['edits'].length || args['edits'].length > 100 || JSON.stringify(args).length > 48000) throw new Error('Use a fresh snapshot and 1 to 100 edits, up to 48 KB.')
      const ids = new Set<string>()
      for (const edit of args['edits']) {
        if (!edit || typeof edit !== 'object' || Array.isArray(edit) || Object.keys(edit).length !== 4 || Object.keys(edit).some(key => !['id', 'expected', 'before', 'after'].includes(key)) || typeof edit.id !== 'string' || !/^b[0-9]{1,6}$/.test(edit.id) || ids.has(edit.id)) throw new Error('Each edit needs a unique observed block ID and expected/before/after text.')
        ids.add(edit.id)
        for (const key of ['expected', 'before', 'after']) {
          const value: unknown = edit[key]
          if (typeof value !== 'string' || value.length > 8000 || [...value].some(char => char.charCodeAt(0) < 32 && !'\t\n\r'.includes(char))) throw new Error('Invalid document text.')
          if (secretsIn(value).length || carriesSecret(value, context.task) || carriesSecret(value, context.read ?? '')) throw new Error('Enter secrets directly, not through document editing.')
        }
        if (edit.after.startsWith('=')) validateWorkbookFormula(edit.after.slice(1))
      }
      return run('documentEdit', args, context)
    },
  }, liveDocumentCompose((args, context) => run('documentCompose', args, context))]
}
