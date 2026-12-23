import type { DesktopObservationDto } from '../shared/desktop.js'
import { STILL_CHANGING } from './desktop-guarded-sequence.js'
import { TARGET_MOVING } from './desktop-settle.js'

interface DesktopOutcome { done: boolean; stillMoving: boolean; reason?: string }
type Result = Record<string, unknown>

const PERMISSIONS: Record<string, string> = {
  accessibility_denied: 'Accessibility',
  screen_recording_denied: 'Screen Recording',
  input_monitoring_denied: 'Input Monitoring',
}
const MOVING = 'the window was still changing, so it is not confirmed'
const UNREAD = 'the field could not be read back'
const NOT_FOUND = 'the text field was not found'
const line = (value: unknown, cap: number) => String(value).replace(/\s+/g, ' ').trim().slice(0, cap)
const holds = (value: string) => `the field holds "${line(value, 60)}"`

function stepFailure(step: Result): { reason: string; stillMoving?: true } | undefined {
  const error = typeof step['error'] === 'string' ? step['error'] : undefined
  const permission = error && PERMISSIONS[error]
  if (permission) return { reason: `${permission} permission is off` }
  if (step['stillChanging'] !== undefined || [STILL_CHANGING, TARGET_MOVING].includes(String(error ?? step['reason'] ?? ''))) return { reason: MOVING, stillMoving: true }
  if (step['noEffect'] !== undefined) return { reason: 'the click had no visible effect' }
  if (error === 'policy_denied') return { reason: 'not approved, nothing was sent' }
  if (error === 'element_not_found') return { reason: NOT_FOUND }
  if (error) return { reason: line(step['reason'] ?? error, 120) }
  if (step['observationMayBeStale']) return { reason: UNREAD }
  return undefined
}

const FIELD = /Text(Area|Field)|ComboBox|TextEdit|Edit\b/i
const SEARCH = /search|find|filter|검색|찾기/i
function focusedField(view: unknown): { value?: string; composer: boolean } {
  const observation = view as DesktopObservationDto | undefined
  const field = observation?.nodes?.find(node => node.runtimeId && node.runtimeId === observation.focusedControl)
  if (!field) return { composer: false }
  const composer = FIELD.test(field.controlType) && !/SearchField/i.test(field.controlType) && !SEARCH.test(field.name ?? '')
  return { composer, ...(typeof field.value === 'string' && !field.valueTruncated ? { value: field.value } : {}) }
}

function textCheck(tool: string, result: Result, text: string): string | undefined {
  const wanted = text.normalize('NFC')
  const receipt = typeof result['value'] === 'string' ? result['value'] : undefined
  const settled = typeof result['valueNow'] === 'string' && result['valueNow'].length >= 600 && result['valueNow'].length < wanted.length && wanted.startsWith(result['valueNow'].normalize('NFC')) ? receipt ?? null : result['valueNow']
  const setField = result['setField'] as { name?: string; type?: string } | undefined
  const focused = tool === 'app_set' ? undefined : focusedField(result['observation'])
  const value = tool === 'app_set' ? (typeof settled === 'string' ? settled : settled === null ? undefined : typeof result['value'] === 'string' ? result['value'] : undefined) : focused!.value
  const typed = result['typed'] as { verified?: boolean; landed?: string } | undefined
  if (tool !== 'app_set' && (!typed || (result['observation'] !== undefined && !focused!.composer))) return NOT_FOUND
  if (tool === 'app_set' && settled === null && 'appNow' in result) return UNREAD
  if (tool === 'app_set' && setField && (/SearchField/i.test(setField.type ?? '') || SEARCH.test(setField.name ?? ''))) return NOT_FOUND
  if (tool === 'app_set' && result['landed'] === false) return UNREAD
  if (value !== undefined && value.normalize('NFC') !== wanted) return holds(value)
  if (typed?.landed !== undefined) return holds(typed.landed)
  if (value === undefined || typed?.verified === false || (tool === 'app_set' && result['exact'] === false)) return UNREAD
  return undefined
}

export function actionFailure(tool: string, args: Result, result: Result): string | undefined {
  if (tool === 'open_app' && (result['error'] || (result['opened'] === false && result['alreadyOpen'] !== true))) return `could not open ${line(args['app'] ?? '', 40)}`
  if (tool === 'app_press' && result['landed'] === false) return 'the press did not land'
  const text = insertedText(tool, args)
  return stepFailure(result)?.reason ?? (text === undefined ? undefined : textCheck(tool, result, text))
}

interface OutcomeState { openFailed?: string; opened?: boolean; text?: string; textFailure?: string }

function desktopOutcome(state: OutcomeState, last: Result): DesktopOutcome | undefined {
  if (state.opened === undefined && state.text === undefined) return undefined
  const failed = state.openFailed ? { reason: state.openFailed } : stepFailure(last) ?? (state.textFailure ? { reason: state.textFailure } : undefined)
  if (failed) return { done: false, stillMoving: !!failed.stillMoving, reason: failed.reason }
  if (state.text === undefined) return undefined
  return { done: true, stillMoving: false }
}

function insertedText(tool: string, args: Result): string | undefined {
  if (tool === 'app_set' || (tool === 'desktop_action' && args['kind'] === 'type')) return typeof args['text'] === 'string' ? args['text'] : undefined
  if (tool !== 'desktop_sequence' || !Array.isArray(args['actions'])) return undefined
  const typed = (args['actions'] as Result[]).filter(action => action['kind'] === 'type').at(-1)?.['text']
  return typeof typed === 'string' ? typed : undefined
}

export function outcomeChain(): { add(tool: string, args: Result, raw: string, task: string | undefined): string } {
  let task: string | undefined
  let state: OutcomeState = {}
  return {
    add(tool, args, raw, nextTask) {
      let result: Result
      try { result = JSON.parse(raw) as Result } catch { return raw }
      if (!result || typeof result !== 'object' || Array.isArray(result)) return raw
      if (nextTask !== task || tool === 'open_app') { task = nextTask; state = {} }
      if (tool === 'open_app') {
        state.opened = !result['error'] && (result['opened'] !== false || result['alreadyOpen'] === true)
        if (state.opened) return raw
        const why = line(result['reason'] ?? result['error'] ?? '', 80)
        state.openFailed = `could not open ${line(args['app'] ?? result['title'] ?? '', 40)}${why ? ` (${why})` : ''}`
      }
      const text = insertedText(tool, args)
      if (text !== undefined) { state.text = text; state.textFailure = textCheck(tool, result, text) }
      const outcome = desktopOutcome(state, result)
      return outcome ? JSON.stringify({ outcome, ...result }) : raw
    },
  }
}
