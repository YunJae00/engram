import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { useBotState } from '../state-slices.js'
import { botChannel } from './botThreads.js'
import { answerDecision, roomDecision, roomShown, visibleGates, type DecisionJob, type DecisionTurn, type RoomDecision, type RoomShown } from '../../../shared/task-waits.js'

export function useRoomDecision(room: string, messages: readonly DecisionTurn[], busy: boolean): { decision: RoomDecision | undefined; shown: RoomShown; answer(text: string, send: (text: string) => void): void } {
  const [jobs, setJobs] = useState<readonly DecisionJob[]>([])
  const [permission, setPermission] = useState<{ lane: string; card: boolean }>()
  const { pressAsks, routineSubmit } = useBotState()
  const resolved = useRef(new Set<string>())
  const lane = botChannel(room)
  useEffect(() => {
    let live = true
    const load = () => void api.tasksList().then(tasks => { if (live) setJobs(tasks) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [room])
  useEffect(() => {
    let heard = false
    const off = api.onPermissionCard((from, next) => { if (from === lane) { heard = true; setPermission({ lane, card: !!next }) } })
    void api.desktopPermissionCard(lane).catch(() => null).then(next => { if (!heard) setPermission({ lane, card: !!next }) })
    return () => { heard = true; off() }
  }, [lane])
  const gates = visibleGates(lane, [...pressAsks.map(ask => ({ type: 'press:ask', channel: ask.channel })), ...(routineSubmit ? [{ type: 'routine:submit', channel: routineSubmit.channel }] : [])], permission?.lane === lane && permission.card)
  const here = { id: room, busy }
  const decision = roomDecision(here, messages, jobs, gates)
  return { decision, shown: roomShown(here, messages), answer: (text, send) => { answerDecision(resolved.current, decision, text, send) } }
}
