import { useMemo, useSyncExternalStore } from 'react'
import type { BotDto } from '../../../shared/types.js'
import { useBotState } from '../state-slices.js'
import { activitySnapshot, type BotActivity } from './botActivity.js'
import { botChannel } from './botThreads.js'
import { botThreads } from './botThreadsLive.js'

const snapshot = () => activitySnapshot(botThreads.getSnapshot().threads)

export function useBotActivity() {
  const value = useSyncExternalStore(botThreads.subscribe, snapshot)
  const states = useMemo(() => new Map<string, BotActivity>(JSON.parse(value)), [value])
  const { pressAsks, routineSubmit, routineWall } = useBotState()
  return (bot: BotDto, active = false): BotActivity => {
    const state = states.get(bot.id) ?? (active ? 'running' : 'ready')
    if (state !== 'running') return state
    const waiting = pressAsks.some((ask) => ask.channel === botChannel(bot.id))
      || routineSubmit?.channel === botChannel(bot.id)
      || routineWall?.channel === botChannel(bot.id)
    return waiting ? 'waiting' : state
  }
}
