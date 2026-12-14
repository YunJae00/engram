import { posix, win32 } from 'node:path'
import type { AgentTool } from './agent-loop.js'
import type { OfficeCourier, OfficeOp } from './office-tools.js'
import { carriesSecret, secretsIn } from './secrets.js'

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
function keys(args: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) throw new Error('Unsupported document argument.')
}
function file(value: unknown, app: string): string {
  const extension = app === 'word' ? '.docx' : '.pptx'
  if (typeof value === 'string' && value.startsWith('/')) {
    if (value.length > 4096 || [...value].some(char => char.charCodeAt(0) < 32) || posix.extname(value).toLowerCase() !== extension) throw new Error(`Use an absolute path to an existing ${extension} document.`)
    return posix.normalize(value)
  }
  if (typeof value !== 'string' || value.length > 260 || !/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)/i.test(value) || [...value].some((char) => char.charCodeAt(0) < 32)
    || /[<>"|?*]/.test(value) || value.startsWith('\\\\.\\') || value.slice(2).includes(':') || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(win32.basename(value)) || win32.extname(value).toLowerCase() !== extension) throw new Error(`Use an absolute path to an existing ${extension} document.`)
  return win32.normalize(value)
}
function editList(value: unknown, app: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.length || value.length > 100 || JSON.stringify(value).length > 48000) throw new Error('Use 1 to 100 edits, at most 48 KB.')
  return value.map((edit) => {
    if (!object(edit)) throw new Error('Each edit is an object.')
    const kind = edit['kind']
    const fields = kind === 'replace' ? ['kind', 'find', 'with'] : app === 'ppt' && kind === 'text' ? ['kind', 'slide', 'shape', 'text'] : app === 'ppt' && kind === 'note' ? ['kind', 'slide', 'text'] : app === 'word' && kind === 'append' ? ['kind', 'text'] : []
    if (!fields.length || Object.keys(edit).length !== fields.length) throw new Error('Invalid edit kind or missing fields.')
    keys(edit, fields)
    for (const key of fields.filter((key) => key !== 'kind')) {
      const value = edit[key]
      if (key === 'slide' || key === 'shape') {
        if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 10000) throw new Error('Slide and shape numbers must be positive integers.')
      } else if (typeof value !== 'string' || value.length > 8000 || [...value].some((char) => char.charCodeAt(0) < 32 && !'\t\r\n'.includes(char)) || (key === 'find' && (!value || value.length > 2000))) throw new Error('Invalid document text.')
    }
    return { ...edit }
  })
}

export function officeEditTools(courier: OfficeCourier): AgentTool[] {
  const observed = new Map<string, string>()
  return ['ppt', 'word'].flatMap((app): AgentTool[] => {
    const target = { file: { type: 'string' } }
    const identity = (path: string) => `${app}:${path.startsWith('/') ? path : path.toLowerCase()}`
    return [{
      name: `${app}_read`, effect: 'read', acts: false,
      description: `Read a ${app === 'ppt' ? '.pptx' : '.docx'} file that is open in its app, by file path, unsaved edits included. Returns the ${app === 'ppt' ? 'deck' : 'file'}'s text and a revision ID for editing; too large a ${app === 'ppt' ? 'deck' : 'file'} is refused.`,
      argsSchema: { type: 'object', additionalProperties: false, required: ['file'], properties: target },
      async run(args, context) {
        if (!object(args)) throw new Error('Supply a file.')
        keys(args, ['file'])
        const path = file(args['file'], app)
        context.signal?.throwIfAborted()
        observed.delete(identity(path))
        const result = await courier.run(`${app}.read` as OfficeOp, { file: path }, context.signal)
        context.signal?.throwIfAborted()
        if (!object(result) || typeof result['revision'] !== 'string' || !/^[a-f0-9]{32}$/.test(result['revision'])) throw new Error('A complete document observation was not returned.')
        if (observed.size >= 32) observed.clear()
        observed.set(identity(path), result['revision'])
        return JSON.stringify(result)
      },
    }, {
      name: `${app}_edit`, effect: 'act', acts: true,
      description: `Edit a ${app === 'ppt' ? '.pptx' : '.docx'} file that is open in its app, using the revision ID from its last read. Changes stay unsaved unless save or saveAs is given. Returns what changed; a stale revision is refused.`,
      argsSchema: { type: 'object', additionalProperties: false, required: ['file', 'revision', 'edits'], properties: {
        ...target, revision: { type: 'string', pattern: '^[a-f0-9]{32}$' }, save: { type: 'boolean' }, saveAs: { type: 'string' },
        edits: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { type: 'string', enum: app === 'ppt' ? ['text', 'replace', 'note'] : ['replace', 'append'] }, slide: { type: 'integer', minimum: 1 }, shape: { type: 'integer', minimum: 1 }, text: { type: 'string' }, find: { type: 'string' }, with: { type: 'string' } } } },
      } },
      async run(args, context) {
        if (!object(args)) throw new Error('Supply a file and revision.')
        keys(args, ['file', 'revision', 'edits', 'save', 'saveAs'])
        const path = file(args['file'], app)
        if (typeof args['revision'] !== 'string' || observed.get(identity(path)) !== args['revision']) throw new Error('Read this document in this chat before editing; use its latest revision.')
        const edits = editList(args['edits'], app)
        for (const edit of edits) for (const key of ['find', 'with', 'text']) if (typeof edit[key] === 'string' && (secretsIn(edit[key]).length || carriesSecret(edit[key], context.task) || carriesSecret(edit[key], context.read ?? ''))) throw new Error('Enter secrets directly, not through document editing.')
        if (args['save'] !== undefined && typeof args['save'] !== 'boolean') throw new Error('save is true or false.')
        const saveAs = args['saveAs'] === undefined ? undefined : file(args['saveAs'], app)
        if (saveAs && (args['save'] === true || identity(saveAs) === identity(path))) throw new Error('Use save:true for the original, or saveAs for a different new file, not both.')
        context.signal?.throwIfAborted()
        observed.delete(identity(path))
        const result = await courier.run(`${app}.edit` as OfficeOp, { file: path, revision: args['revision'], edits, ...(args['save'] === true ? { save: true } : {}), ...(saveAs ? { saveAs } : {}) }, context.signal)
        context.signal?.throwIfAborted()
        return JSON.stringify(result)
      },
    }]
  })
}
