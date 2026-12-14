import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { answerDecision, roomDecision, type DecisionJob, type DecisionTurn, type RoomDecision } from '../../../shared/task-waits.js'

export function useRoomDecision(room: string, messages: readonly DecisionTurn[], busy: boolean): { decision: RoomDecision | undefined; answer(text: string, send: (text: string) => void): void } {
  const [jobs, setJobs] = useState<readonly DecisionJob[]>([])
  const resolved = useRef(new Set<string>())
  useEffect(() => {
    let live = true
    const load = () => void api.tasksList().then(tasks => { if (live) setJobs(tasks) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [room])
  const decision = roomDecision({ id: room, busy }, messages, jobs, 0)
  return { decision, answer: (text, send) => { answerDecision(resolved.current, decision, text, send) } }
}
