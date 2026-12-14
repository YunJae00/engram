import { desktopReadOptions, DESKTOP_READ_PROPERTIES, type DesktopReadOptions } from './desktop-read-options.js'
import type { AgentTool, AgentToolContext } from './agent-loop.js'
import { exactKeys, plainRecord, printable, requireNoLocalPage, requirePublicText } from './tool-args.js'
import { READER, readerOf, type Reader } from './people-text.js'

const QUIET_KEYS = ['Enter', 'Escape', 'Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Control+Enter'] as const
export interface QuietPressOptions { key?: typeof QUIET_KEYS[number]; state?: 'checked' | 'unchecked' | 'selected' | 'expanded' | 'collapsed'; action?: 'scroll_up' | 'scroll_down' | 'scroll_left' | 'scroll_right' | 'scroll_into_view' }
export interface QuietCourier {
  scan(app: string, find: string | undefined, signal?: AbortSignal, options?: DesktopReadOptions): Promise<string>
  set(app: string, snapshot: string, control: string, text: string, expected: string | undefined, reader: Reader, context: AgentToolContext): Promise<string>
  press(app: string, snapshot: string, control: string, context: AgentToolContext, options?: QuietPressOptions): Promise<string>
  text(app: string, snapshot: string | undefined, control: string | undefined, settleSeconds: number, signal?: AbortSignal): Promise<string>
}

export const QUIET_TOOLS = ['app_read', 'app_set', 'app_press', 'app_text']
const APP_CAP = 80
const CONTROL = /^[ct][0-9]{1,5}$/
const SNAPSHOT = /^[a-f0-9]{32}$/

const appOf = (value: unknown): string | null => typeof value === 'string' && value.trim() && value.length <= APP_CAP && printable(value) ? value.trim() : null
const snapshotOf = (value: unknown): string | null => typeof value === 'string' && SNAPSHOT.test(value) ? value : null
const controlOf = (value: unknown): string | null => typeof value === 'string' && CONTROL.test(value) ? value : null
const textOf = (value: unknown, max: number): string | null => typeof value === 'string' && value.length <= max && printable(value.replace(/[\r\n\t]/g, '')) ? value : null

export function quietDesktopTools(courier: QuietCourier): AgentTool[] {
  return [
    {
      name: 'app_read', effect: 'read', acts: false,
      description: 'Read an app in the background: its fields and controls, each with an ID and what it accepts, and the text on screen, with a snapshot ID. find narrows it to a phrase; mode skeleton returns the top levels only.',
      argsSchema: { type: 'object', additionalProperties: false, required: ['app'], properties: { ...DESKTOP_READ_PROPERTIES, app: { type: 'string', minLength: 1, maxLength: APP_CAP }, find: { type: 'string', minLength: 1, maxLength: 200 } } },
      async run(args, context) {
        context.signal?.throwIfAborted()
        if (!plainRecord(args) || !Reflect.ownKeys(args).every(key => typeof key === 'string' && ['app', 'find', 'mode', 'root', 'snapshot'].includes(key))) return 'app_read takes app and an optional find.'
        const app = appOf(args['app'])
        const find = 'find' in args ? textOf(args['find'], 200) : undefined
        const options = desktopReadOptions(args)
        if (!options) return 'Use mode full or skeleton, or root with its snapshot; root cannot be combined with skeleton.'
        if (!app || find === null) return 'app_read takes app: a word from the window title, and an optional find phrase.'
        return courier.scan(app, find?.trim() || undefined, context.signal, ...(Object.keys(options).length ? [options] : []))
      },
    },
    {
      name: 'app_set', effect: 'act', acts: true,
      description: 'Put text into one field of an app in the background as its whole value, without pressing Enter. Returns whether the text landed, the field read back and the app read again with a new snapshot ID.',
      argsSchema: {
        type: 'object', additionalProperties: false, required: ['app', 'snapshot', 'control', 'text', 'reader'],
        properties: { app: { type: 'string', minLength: 1, maxLength: APP_CAP }, snapshot: { type: 'string', minLength: 32, maxLength: 32 }, control: { type: 'string', pattern: '^c[0-9]+$' }, text: { type: 'string', minLength: 1, maxLength: 2000 }, reader: READER, expected: { type: 'string', maxLength: 2000 } },
      },
      async run(args, context) {
        context.signal?.throwIfAborted()
        if (!plainRecord(args) || !exactKeys(args, 'expected' in args ? ['app', 'snapshot', 'control', 'text', 'reader', 'expected'] : ['app', 'snapshot', 'control', 'text', 'reader'])) return 'app_set takes app, snapshot, control, text, reader and an optional expected. Nothing was typed.'
        const app = appOf(args['app']), snapshot = snapshotOf(args['snapshot']), control = controlOf(args['control']), text = textOf(args['text'], 2000)
        const expected = 'expected' in args ? textOf(args['expected'], 2000) : undefined, reader = readerOf(args['reader'])
        if (!reader) return 'Typing needs reader: people when another person will read the words, app when the program will. Nothing was typed.'
        if (!app || !snapshot || !control || !text || expected === null) return 'app_set needs the snapshot and a control ID from app_read, and printable text up to 2000 characters.'
        requirePublicText(text, context)
        requireNoLocalPage(text)
        if (expected) requirePublicText(expected, context)
        return courier.set(app, snapshot, control, text, expected, reader, context)
      },
    },
    {
      name: 'app_press', effect: 'act', acts: true,
      description: 'Press one control of an app in the background, send it a key, set its state or scroll it. Anything that sends or cannot be undone asks the person first. Returns the app read again with a new snapshot ID.',
      argsSchema: { type: 'object', additionalProperties: false, required: ['app', 'snapshot', 'control'], properties: { app: { type: 'string', minLength: 1, maxLength: APP_CAP }, snapshot: { type: 'string', minLength: 32, maxLength: 32 }, control: { type: 'string', pattern: '^c[0-9]+$' }, key: { type: 'string', enum: QUIET_KEYS }, state: { type: 'string', enum: ['checked', 'unchecked', 'selected', 'expanded', 'collapsed'] }, action: { type: 'string', enum: ['scroll_up', 'scroll_down', 'scroll_left', 'scroll_right', 'scroll_into_view'] } } },
      async run(args, context) {
        context.signal?.throwIfAborted()
        if (!plainRecord(args) || !exactKeys(args, ['app', 'snapshot', 'control', ...('state' in args ? ['state'] : []), ...('action' in args ? ['action'] : []), ...('key' in args ? ['key'] : [])])) return 'app_press takes app, snapshot and control.'
        const app = appOf(args['app']), snapshot = snapshotOf(args['snapshot']), control = controlOf(args['control'])
        if (!app || !snapshot || !control) return 'app_press needs the snapshot and a control ID from app_read.'
        const state = args['state']
        if (state !== undefined && (typeof state !== 'string' || !['checked', 'unchecked', 'selected', 'expanded', 'collapsed'].includes(state))) return 'Use a supported desired state from app_read.'
        const action = args['action']
        if (action !== undefined && (state !== undefined || typeof action !== 'string' || !['scroll_up', 'scroll_down', 'scroll_left', 'scroll_right', 'scroll_into_view'].includes(action))) return 'Use one supported scroll action without state.'
        const key = args['key']
        if (key !== undefined && (state !== undefined || action !== undefined || !QUIET_KEYS.includes(key as typeof QUIET_KEYS[number]))) return 'Use one supported quiet key without state or action.'
        const options = { ...(key ? { key } : {}), ...(state ? { state } : {}), ...(action ? { action } : {}) } as QuietPressOptions
        return courier.press(app, snapshot, control, context, ...(Object.keys(options).length ? [options] : []))
      },
    },
    {
      name: 'app_text', effect: 'read', acts: false,
      description: 'Read the text of an app or of one of its controls in the background. settleSeconds waits until the text has stopped changing for that long. Returns the text, marked when it was cut short.',
      argsSchema: {
        type: 'object', additionalProperties: false, required: ['app'],
        properties: { app: { type: 'string', minLength: 1, maxLength: APP_CAP }, snapshot: { type: 'string', minLength: 32, maxLength: 32 }, control: { type: 'string', pattern: '^[ct][0-9]+$' }, settleSeconds: { type: 'integer', minimum: 0, maximum: 120 } },
      },
      async run(args, context) {
        context.signal?.throwIfAborted()
        if (!plainRecord(args) || !Object.keys(args).every(key => ['app', 'snapshot', 'control', 'settleSeconds'].includes(key)) || ('control' in args && !('snapshot' in args))) return 'app_text takes app, an optional snapshot with control, and an optional settleSeconds.'
        const app = appOf(args['app'])
        const snapshot = 'snapshot' in args ? snapshotOf(args['snapshot']) : undefined
        const control = 'control' in args ? controlOf(args['control']) : undefined
        const settle = 'settleSeconds' in args ? args['settleSeconds'] : 0
        if (!app || snapshot === null || control === null || typeof settle !== 'number' || !Number.isInteger(settle) || settle < 0 || settle > 120) return 'app_text takes app, an optional snapshot and control from app_read, and settleSeconds from 0 to 120.'
        return courier.text(app, snapshot, control, settle, context.signal)
      },
    },
  ]
}

export function quietStepSummary(name: string, args: Record<string, unknown>): string | null {
  const app = typeof args['app'] === 'string' && args['app'].trim() ? args['app'].trim() : 'the app'
  if (name === 'app_read') return `read ${app}`
  if (name === 'app_set') return `set text in ${app}`
  if (name === 'app_press') return `press in ${app}`
  if (name === 'app_text') return `read text from ${app}`
  return null
}
