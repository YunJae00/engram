import { appNameMatch, similarApps } from './app-names.js'
import { desktopReadOptions, DESKTOP_READ_PROPERTIES, type DesktopReadOptions } from './desktop-read-options.js'
import type { AgentTool, AgentToolContext, ToolOutcome } from './agent-loop.js'
import { QUIET_TOOLS, quietStepSummary } from './desktop-quiet-tools.js'
import { exactKeys, plainRecord, printable, requireNoLocalPage, requirePublicText } from './tool-args.js'
import { READER, readerOf, type Reader } from './people-text.js'

export type DesktopAction =
  | { kind: 'click'; snapshot: string; element: string }
  | { kind: 'click'; snapshot: string; x: number; y: number }
  | { kind: 'type'; snapshot: string; text: string; reader: Reader }
  | { kind: 'replace'; snapshot: string; element: string; expected: string; text: string; reader: Reader }
  | { kind: 'scroll'; snapshot: string; delta: number }
  | { kind: 'key'; snapshot: string; key: string }

export type DesktopGuardedAction = { snapshot: string; target: { name: string; controlType: string; element?: string } } & (
  | { kind: 'click' }
  | { kind: 'type'; text: string; reader: Reader }
  | { kind: 'replace'; expected: string; text: string; reader: Reader }
  | { kind: 'key'; key: string }
  | { kind: 'verify'; value: string }
  | { kind: 'wait' }
)
export type DesktopSequenceAction = DesktopAction | DesktopGuardedAction

interface DesktopCourier {
  windows?(signal?: AbortSignal): Promise<string>
  apps?(signal?: AbortSignal): Promise<string>
  attach?(app: string, signal?: AbortSignal): Promise<string>
  open?(app: string, signal?: AbortSignal, task?: string): Promise<string>
  read(signal?: AbortSignal, app?: string, options?: DesktopReadOptions): Promise<string>
  look?(signal?: AbortSignal, app?: string): Promise<ToolOutcome>
  act?(action: DesktopAction, context: AgentToolContext): Promise<string>
  sequence?(actions: DesktopSequenceAction[], context: AgentToolContext): Promise<string>
}

const DESKTOP_TOOLS = new Set([...QUIET_TOOLS, 'list_apps', 'open_app', 'list_windows', 'read_desktop', 'look_desktop', 'desktop_action', 'desktop_sequence', 'read_live_document', 'edit_live_document', 'compose_live_document'])
const KINDS = new Set(['click', 'type', 'replace', 'scroll', 'key'])
const KEYS = ['Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space']
KEYS.push('Control+A', 'Control+B', 'Control+I', 'Control+U', 'Control+F', 'Control+Home', 'Control+End', 'Control+ArrowLeft', 'Control+ArrowRight', 'Shift+Home', 'Shift+End', 'Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Control+Shift+Home', 'Control+Shift+End', 'Control+Shift+ArrowLeft', 'Control+Shift+ArrowRight')
KEYS.push('Shift+Tab', 'Control+Tab', 'Control+Shift+Tab', 'F6', 'Shift+F6', 'Control+L', 'Control+N', 'Control+H')
const APP_CAP = 80
const APP_MATCHES = 20

function appOf(args: unknown, tool: string): { ok: true; app?: string } | { ok: false; error: string } {
  if (!plainRecord(args)) return { ok: false, error: `${tool} takes no arguments beyond an optional app.` }
  if (exactKeys(args, [])) return { ok: true }
  const app = args['app']
  if (exactKeys(args, ['app']) && typeof app === 'string' && app.trim() && app.length <= APP_CAP && printable(app)) return { ok: true, app: app.trim() }
  return { ok: false, error: `${tool} takes an optional app: a word from the window title, up to ${APP_CAP} characters.` }
}

function actionOf(args: Record<string, unknown>, context: AgentToolContext): DesktopAction {
  if (!plainRecord(args)) throw new Error('Desktop action arguments must be a plain object.')
  const snapshot = args['snapshot']
  if (typeof snapshot !== 'string' || !snapshot.trim() || snapshot.length > 160 || !printable(snapshot)) throw new Error('Observe the app to obtain a valid snapshot first.')
  const reader = readerOf(args['reader'])
  if ((args['kind'] === 'type' || args['kind'] === 'replace') && !reader) throw new Error('Typing needs reader: people when another person will read the words, app when the program will. Nothing was typed.')
  switch (args['kind']) {
    case 'click': {
      const element = args['element']
      if (exactKeys(args, ['kind', 'snapshot', 'element']) && typeof element === 'string' && element.length <= 160 && /^e[0-9]+$/.test(element)) return { kind: 'click', snapshot, element }
      const x = args['x'], y = args['y']
      if (exactKeys(args, ['kind', 'snapshot', 'x', 'y']) && typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) return { kind: 'click', snapshot, x, y }
      break
    }
    case 'type': {
      const text = args['text']
      if (!exactKeys(args, ['kind', 'snapshot', 'text', 'reader']) || typeof text !== 'string' || !text || text.length > 2000 || !printable(text)) break
      requirePublicText(text, context)
      requireNoLocalPage(text)
      return { kind: 'type', snapshot, text, reader: reader! }
    }
    case 'replace': {
      const element = args['element'], expected = args['expected'], text = args['text']
      if (!exactKeys(args, ['kind', 'snapshot', 'element', 'expected', 'text', 'reader']) || typeof element !== 'string' || !/^e[0-9]{1,8}$/.test(element)
        || typeof expected !== 'string' || expected.length > 2000 || !printable(expected.replace(/[\r\n\t]/g, ''))
        || typeof text !== 'string' || !text || text.length > 2000 || !printable(text)) break
      requirePublicText(expected, context)
      requirePublicText(text, context)
      requireNoLocalPage(text)
      return { kind: 'replace', snapshot, element, expected, text, reader: reader! }
    }
    case 'scroll': {
      const delta = args['delta']
      if (exactKeys(args, ['kind', 'snapshot', 'delta']) && typeof delta === 'number' && Number.isInteger(delta) && delta >= -10 && delta <= 10 && delta !== 0) return { kind: 'scroll', snapshot, delta }
      break
    }
    case 'key': {
      const key = args['key']
      if (exactKeys(args, ['kind', 'snapshot', 'key']) && typeof key === 'string' && KEYS.includes(key)) return { kind: 'key', snapshot, key }
      break
    }
  }
  throw new Error('Invalid desktop action. Use exactly one click target, printable text, a nonzero scroll delta from -10 to 10, or one supported key.')
}

function guardedActionOf(args: Record<string, unknown>, context: AgentToolContext): DesktopGuardedAction {
  const { target, ...input } = args
  if (!plainRecord(target) || !exactKeys(target, 'element' in target ? ['name', 'controlType', 'element'] : ['name', 'controlType']) || typeof target['name'] !== 'string'
    || (!target['name'].trim() && !('element' in target)) || target['name'].length > 512 || !printable(target['name'])
    || typeof target['controlType'] !== 'string' || !/^[A-Za-z]{1,40}$/.test(target['controlType'])) throw new Error('Use an exact accessible name and controlType for each target.')
  if ('element' in target && (typeof target['element'] !== 'string' || !/^e[0-9]{1,8}$/.test(target['element']))) throw new Error('Use an element ID from the starting observation to anchor a target.')
  const selector = { name: target['name'], controlType: target['controlType'], ...('element' in target ? { element: target['element'] as string } : {}) }
  if (input['kind'] === 'wait') {
    if (!exactKeys(input, ['kind', 'snapshot'])) throw new Error('Wait takes only an explicit target and the shared snapshot.')
    actionOf({ kind: 'key', snapshot: input['snapshot'], key: 'Tab' }, context)
    return { kind: 'wait', snapshot: input['snapshot'] as string, target: selector }
  }
  if (input['kind'] === 'verify') {
    if (!exactKeys(input, ['kind', 'snapshot', 'value']) || typeof input['value'] !== 'string' || input['value'].length > 2000 || !printable(input['value'].replace(/[\r\n\t]/g, ''))) throw new Error('Verification requires an exact field value, up to 2000 characters; line breaks and tabs are allowed.')
    requirePublicText(input['value'], context)
    actionOf({ kind: 'key', snapshot: input['snapshot'], key: 'Tab' }, context)
    return { kind: 'verify', snapshot: input['snapshot'] as string, target: selector, value: input['value'] }
  }
  const targeted = input['kind'] === 'click' || input['kind'] === 'replace'
  if (targeted && !exactKeys(input, input['kind'] === 'click' ? ['kind', 'snapshot'] : ['kind', 'snapshot', 'expected', 'text', 'reader'])) throw new Error('A named target replaces the element or coordinates.')
  const action = actionOf(targeted ? { ...input, element: 'e0' } : input, context)
  if (action.kind === 'scroll' || (action.kind === 'key' && action.key === 'Escape')) throw new Error('Use individual actions for scrolling or ending control.')
  if (action.kind === 'click') return { kind: 'click', snapshot: action.snapshot, target: selector }
  if (action.kind === 'replace') return { kind: 'replace', snapshot: action.snapshot, target: selector, expected: action.expected, text: action.text, reader: action.reader }
  return { ...action, target: selector }
}

export function isDesktopTool(name: string): boolean { return DESKTOP_TOOLS.has(name) }
export function desktopScopeTools(tools: AgentTool[]): AgentTool[] { return tools }

export function desktopStepArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (name === 'edit_live_document') return { snapshot: args['snapshot'], edits: '[redacted]' }
  if (name === 'compose_live_document') return { snapshot: args['snapshot'], composition: '[redacted]' }
  if (name.startsWith('file_')) return Object.fromEntries(Object.entries(args).filter(([key]) => ['path', 'name', 'sheet', 'range', 'offset', 'sourcePath', 'expectedSha256'].includes(key)))
  if (name === 'desktop_sequence') return { snapshot: args['snapshot'], actions: '[redacted]' }
  if (name === 'app_set') return { ...args, ...('text' in args ? { text: '[redacted]' } : {}), ...('expected' in args ? { expected: '[redacted]' } : {}) }
  if (name !== 'desktop_action') return args
  return { ...args, ...('text' in args ? { text: '[redacted]' } : {}), ...('expected' in args ? { expected: '[redacted]' } : {}) }
}

export function desktopStepSummary(name: string, args: Record<string, unknown>): string | null {
  if (name.startsWith('file_')) return typeof args['name'] === 'string' ? args['name'].slice(0, 120) : 'saved file'
  if (!isDesktopTool(name)) return null
  const quiet = quietStepSummary(name, args)
  if (quiet) return quiet
  if (name === 'list_windows') return 'open windows'
  if (name === 'list_apps') return 'available app launchers'
  if (name === 'desktop_sequence') return 'a verified sequence on the desktop'
  if (name === 'open_app') return `open ${String(args['app'] ?? 'app')}`
  if (name !== 'desktop_action') return typeof args['app'] === 'string' && args['app'] ? `${args['app']} on the desktop` : 'the desktop'
  const kind = args['kind']
  return typeof kind === 'string' && KINDS.has(kind) ? `${kind} on the desktop` : 'invalid desktop action'
}

const APP_SCHEMA = { type: 'object', additionalProperties: false, properties: { app: { type: 'string', minLength: 1, maxLength: APP_CAP } } }

export function desktopTools(courier: DesktopCourier): AgentTool[] {
  const tools: AgentTool[] = []
  const apps = courier.apps, open = courier.open
  if (apps && open) tools.push({
    name: 'list_apps', effect: 'read', acts: false,
    description: 'List the apps that can be opened on this computer, each with its ID. System, security and terminal apps are left out.',
    argsSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (!plainRecord(args) || !exactKeys(args, [])) return 'list_apps takes no arguments.'
      try { return await apps(context.signal) } finally { context.signal?.throwIfAborted() }
    },
  }, {
    name: 'open_app', effect: 'act', acts: true,
    description: 'Open an app by its name or ID. Returns the opened app and how it is shown, or the matching names when several or none match.',
    argsSchema: { type: 'object', additionalProperties: false, required: ['app'], properties: { app: { type: 'string', minLength: 1, maxLength: APP_CAP } } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (!plainRecord(args) || !exactKeys(args, ['app']) || typeof args['app'] !== 'string' || !args['app'].trim() || args['app'].length > APP_CAP || /[\\/:*?"<>|&;$`]/.test(args['app'])) return 'open_app takes app: the app name or bundle identity, or an ID an earlier open_app answer gave. Paths and commands are not accepted.'
      try {
        const asked = args['app'].trim()
        const opaque = /^[a-f0-9]{64}$/.test(asked)
        if (courier.attach) {
          const attached = await courier.attach(asked, context.signal)
          if (attached) return attached
        }
        if (opaque && !courier.attach) return await open(asked, context.signal, context.task)
        const listed = JSON.parse(await apps(context.signal)) as { id: string; name: string; aliases?: string[] }[]
        if (opaque) {
          const entry = listed.find(app => app.id === asked)
          if (entry && courier.attach) {
            const attached = await courier.attach(entry.name, context.signal)
            if (attached) return attached
          }
          return await open(asked, context.signal, context.task)
        }
        const wanted = asked.toLocaleLowerCase()
        const exact = listed.filter(app => appNameMatch(app, wanted, true))
        const near = exact.length ? exact : listed.filter(app => appNameMatch(app, wanted))
        if (near.length === 1) return await open(near[0]!.id, context.signal, context.task)
        return JSON.stringify(near.length
          ? { opened: false, reason: `Several apps match "${asked}"; call open_app again with the ID of the one meant.`, matches: near.slice(0, APP_MATCHES) }
          : { opened: false, reason: `No catalog name matches "${asked}". This does not prove the app is uninstalled. These are only similar-name suggestions, not the full catalog. Try its other display name or bundle identity.`, catalogCount: listed.length, suggestions: similarApps(listed, asked).map(app => app.name) })
      } finally { context.signal?.throwIfAborted() }
    },
  })
  const windows = courier.windows
  if (windows) tools.push({
    name: 'list_windows', effect: 'read', acts: false,
    description: 'List the app windows open on this computer, with the one in front marked. Reading the list takes no control.',
    argsSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (!plainRecord(args) || !exactKeys(args, [])) return 'list_windows takes no arguments.'
      try { return await windows(context.signal) }
      finally { context.signal?.throwIfAborted() }
    },
  })
  tools.push({
    name: 'read_desktop', effect: 'read', acts: false,
    description: 'Read the text and controls of an app as an outline, with a snapshot ID for acting on it. Takes no input control. mode skeleton returns the top levels only; root reads one branch.',
    argsSchema: { ...APP_SCHEMA, properties: { ...APP_SCHEMA.properties, ...DESKTOP_READ_PROPERTIES } },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (!plainRecord(args) || !Reflect.ownKeys(args).every(key => typeof key === 'string' && ['app', 'mode', 'root', 'snapshot'].includes(key))) return 'read_desktop takes optional app, mode, root and snapshot.'
      const options = desktopReadOptions(args)
      if (!options) return 'Use mode full or skeleton, or root with its snapshot.'
      const app = appOf('app' in args ? { app: args['app'] } : {}, 'read_desktop')
      if (!app.ok) return app.error
      try { return await courier.read(context.signal, app.app, ...(Object.keys(options).length ? [options] : [])) }
      finally { context.signal?.throwIfAborted() }
    },
  })
  const look = courier.look
  if (look) tools.push({
    name: 'look_desktop', effect: 'read', acts: false,
    description: 'Take a picture of an app, with a snapshot ID for acting on it. Takes no input control.',
    argsSchema: APP_SCHEMA,
    async run(args, context) {
      context.signal?.throwIfAborted()
      const app = appOf(args, 'look_desktop')
      if (!app.ok) return app.error
      return 'This model reads text only. Use read_desktop to inspect the app.'
    },
    async runRich(args, context) {
      context.signal?.throwIfAborted()
      const app = appOf(args, 'look_desktop')
      if (!app.ok) return { text: app.error }
      try { return await look(context.signal, app.app) }
      finally { context.signal?.throwIfAborted() }
    },
  })
  const act = courier.act
  if (act) tools.push({
    name: 'desktop_action', effect: 'act', acts: true,
    description: 'Do one action in the app in front with the real mouse and keyboard: click, type, replace a field\'s whole value, scroll or press a key. Needs the person\'s approval card. Returns what the app shows after it.',
    argsSchema: {
      type: 'object', additionalProperties: false, required: ['kind', 'snapshot'],
      properties: {
        kind: { type: 'string', enum: [...KINDS] }, snapshot: { type: 'string', minLength: 1, maxLength: 160 },
        element: { type: 'string', pattern: '^e[0-9]+$' },
        x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 },
        text: { type: 'string', minLength: 1, maxLength: 2000 }, reader: READER,
        expected: { type: 'string', maxLength: 2000, description: 'Exact complete current field value from the observation, required for replace.' },
        delta: { type: 'integer', minimum: -10, maximum: 10 }, key: { type: 'string', enum: KEYS },
      },
      oneOf: [
        { properties: { kind: { const: 'click' } }, required: ['element'], not: { anyOf: [{ required: ['x'] }, { required: ['y'] }] } },
        { properties: { kind: { const: 'click' } }, required: ['x', 'y'], not: { required: ['element'] } },
        { properties: { kind: { const: 'type' } }, required: ['text', 'reader'] },
        { properties: { kind: { const: 'replace' } }, required: ['element', 'expected', 'text', 'reader'] },
        { properties: { kind: { const: 'scroll' } }, required: ['delta'] },
        { properties: { kind: { const: 'key' } }, required: ['key'] },
      ],
    },
    async run(args, context) {
      context.signal?.throwIfAborted()
      const action = actionOf(args, context)
      try { return await act(action, context) }
      finally { context.signal?.throwIfAborted() }
    },
  })
  const sequence = courier.sequence
  if (sequence) tools.push({
    name: 'desktop_sequence', effect: 'act', acts: true,
    description: 'Do up to 12 known actions in the app in front, in order, with the real mouse and keyboard. Needs the person\'s approval card. Checked as a whole before it starts; stops at the first failure. Returns the last observation.',
    argsSchema: {
      type: 'object', additionalProperties: false, required: ['snapshot', 'actions'],
      properties: {
        snapshot: { type: 'string', minLength: 1, maxLength: 160 },
        actions: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false, required: ['kind'], properties: {
          kind: { type: 'string', enum: ['click', 'type', 'replace', 'key', 'verify', 'wait'] }, element: { type: 'string', pattern: '^e[0-9]+$' },
          text: { type: 'string', minLength: 1, maxLength: 2000 }, reader: READER, key: { type: 'string', enum: KEYS },
          expected: { type: 'string', maxLength: 2000, description: 'Exact complete current field value, required for replace.' },
          target: { type: 'object', additionalProperties: false, required: ['name', 'controlType'], properties: { name: { type: 'string', maxLength: 512, description: 'Exact accessible name; an empty name requires an element anchor.' }, controlType: { type: 'string', minLength: 1, maxLength: 40 }, element: { type: 'string', pattern: '^e[0-9]{1,8}$' } } },
          value: { type: 'string', maxLength: 2000 },
        } } },
      },
    },
    async run(args, context) {
      context.signal?.throwIfAborted()
      if (!plainRecord(args) || !exactKeys(args, ['snapshot', 'actions']) || !Array.isArray(args['actions']) || args['actions'].length < 1 || args['actions'].length > 12) throw new Error('Use snapshot and 1 to 12 actions. Example: {"snapshot":"<snapshot>","actions":[{"kind":"click","element":"e0"}]}')
      let actions: DesktopSequenceAction[]
      try {
        actions = args['actions'].map((step: unknown) => {
          if (!plainRecord(step) || 'snapshot' in step) throw new Error('Sequence actions share the outer snapshot.')
          if ('target' in step) return guardedActionOf({ ...step, snapshot: args['snapshot'] }, context)
          const action = actionOf({ ...step, snapshot: args['snapshot'] }, context)
          if (action.kind === 'scroll' || (action.kind === 'click' && !('element' in action))) throw new Error('Sequence actions require stable element targets, typing or supported keys.')
          return action
        })
        const guarded = actions.some((action) => 'target' in action)
        if (guarded && !actions.every((action) => 'target' in action)) throw new Error('Every step in guarded mode needs an explicit target.')
        if (!guarded && actions.some((action) => action.kind === 'replace')) throw new Error('Replacement batches require guarded targets and exact expected values.')
        if (!guarded && actions[0]?.kind !== 'click') throw new Error('Start a sequence with an observed element click to establish its input target.')
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)} Example: {"snapshot":"<snapshot>","actions":[{"kind":"click","element":"e0"}]}`)
      }
      try { return await sequence(actions, context) } finally { context.signal?.throwIfAborted() }
    },
  })
  return tools
}
