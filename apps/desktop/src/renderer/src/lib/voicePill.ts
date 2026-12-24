import type { EngramEvent } from '../../../shared/types.js'
import { isStep } from '../../../shared/bot-state.js'
import { botChannel } from '../../../shared/place.js'
import type { SetupItem } from '../../../shared/voice-setup.js'
import type { Translate } from '../i18n.js'
import { activityLabel } from './pendingStatus.js'

export interface PillLane { working: boolean; first?: string; lines: string[]; answer?: string; stopped?: string }
export const PILL_IDLE: PillLane = { working: false, lines: [] }
export const PILL_HOLD_MS = 8000

export function pillSeen(lane: PillLane, event: EngramEvent, room: string): PillLane {
  if (event.type === 'bot:quick') return event.botId === room ? { working: true, lines: [] } : lane
  if (!('channel' in event) || event.channel !== botChannel(room) || ('by' in event && event.by)) return lane
  if (event.type === 'bot:working') return event.working === lane.working ? lane : event.working ? { working: true, lines: [] } : { ...lane, working: false, lines: [] }
  if (event.type === 'chat:first') return { ...lane, first: event.text }
  if (event.type === 'bot:step') return { ...lane, lines: [...lane.lines.slice(-3), event.line] }
  if (event.type === 'chat:error') return { ...lane, lines: [] }
  if (event.type !== 'chat:done') return lane
  if (event.stop) return { working: lane.working, lines: [], stopped: event.text }
  return event.text.trim() ? { working: lane.working, lines: [], answer: event.text } : { ...lane, lines: [] }
}

export const pillSettled = (lane: PillLane): PillLane => ({ working: lane.working, lines: lane.lines, ...(lane.working && lane.first !== undefined ? { first: lane.first } : {}) })

export type PillLine = { kind: 'setup' | 'stopped' | 'answer' | 'step' | 'first' | 'typing' | 'listening' | 'idle'; text: string }

export function setupLine(t: Translate, item: SetupItem): string {
  if (item.kind === 'signIn') return t('voice.signIn')
  if (item.kind === 'permission') return t(`setup.${item.name}`)
  if (item.kind === 'speech') return item.percent === null ? t('setup.speech') : t('setup.fetching', { percent: item.percent })
  return t(`setup.${item.kind}`)
}

export function pillLine(t: Translate, pill: { setup: SetupItem | null; listening: boolean; name: string }, lane: PillLane): PillLine {
  const { setup } = pill
  if (setup?.kind === 'signIn') return { kind: 'setup', text: setupLine(t, setup) }
  if (lane.stopped !== undefined) return { kind: 'stopped', text: lane.stopped }
  if (lane.answer !== undefined) return { kind: 'answer', text: lane.answer }
  if (setup?.kind === 'permission') return { kind: 'setup', text: setupLine(t, setup) }
  if (lane.working && lane.lines.some(isStep)) return { kind: 'step', text: activityLabel(t, lane.lines, false, pill.name) }
  if (lane.working && lane.first !== undefined) return { kind: 'first', text: lane.first }
  if (lane.working) return { kind: 'typing', text: activityLabel(t, [], false, pill.name) }
  if (setup) return { kind: 'setup', text: setupLine(t, setup) }
  return pill.listening ? { kind: 'listening', text: t('voice.listening') } : { kind: 'idle', text: t('voice.placeholder') }
}
