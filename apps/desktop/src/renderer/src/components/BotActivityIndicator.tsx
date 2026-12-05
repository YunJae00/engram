import { CircleAlert, LoaderCircle, Pause } from 'lucide-react'
import { t } from '../i18n.js'
import type { BotActivity } from '../lib/botActivity.js'

export function botActivityLabel(state: BotActivity): string {
  return t(state === 'error' ? 'mission.stateError' : state === 'waiting' ? 'mission.stateWaiting' : `mission.${state}`)
}

export function BotActivityIndicator({ state }: { state: BotActivity }) {
  if (state === 'ready') return null
  const Icon = state === 'running' ? LoaderCircle : state === 'waiting' ? Pause : CircleAlert
  return <Icon className="bot-activity-icon" data-state={state} size={14} role="img" aria-label={botActivityLabel(state)} />
}
