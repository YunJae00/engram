import { useEffect, useRef, useState } from 'react'
import type { SpeechState } from '../../../shared/types.js'
import { uiLanguage } from '../i18n.js'

const QUIET_MS = 1200
const LONGEST_MS = 30_000

let known: Promise<SpeechState> | undefined
const speechState = (): Promise<SpeechState> => known ??= window.engram.speechState().catch(() => 'unavailable' as const)
const listen = (room: string | null): void => { void window.engram.speechListen(room, uiLanguage() === 'ko').catch(() => undefined) }

type Listening = 'off' | 'starting' | 'on'

export function useListening(room: string) {
  const [state, setState] = useState<SpeechState>('unavailable')
  const [phase, setPhase] = useState<Listening>('off')
  const [heard, setHeard] = useState('')
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined)
  const phaseRef = useRef(phase)
  phaseRef.current = phase

  const stop = () => {
    clearTimeout(quiet.current)
    setPhase('off')
    setHeard('')
    listen(null)
  }
  const stopRef = useRef(stop)
  stopRef.current = stop

  useEffect(() => {
    let live = true
    void speechState().then(next => { if (live) setState(next) })
    return () => { live = false }
  }, [])

  useEffect(() => window.engram.onEvent(event => {
    if (event.type === 'speech:listening') {
      if (event.room === room) { setPhase('on'); setState('ready') }
      else if (phaseRef.current !== 'off') { clearTimeout(quiet.current); setPhase('off'); setHeard('') }
      return
    }
    if (event.type !== 'speech:heard' || event.room !== room || phaseRef.current === 'off') return
    clearTimeout(quiet.current)
    setHeard(event.final ? '' : event.text)
    if (event.final) quiet.current = setTimeout(() => stopRef.current(), QUIET_MS)
  }), [room])

  useEffect(() => {
    if (phase === 'off') return
    const esc = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      stopRef.current()
    }
    document.addEventListener('keydown', esc, true)
    const longest = phase === 'on' ? setTimeout(() => stopRef.current(), LONGEST_MS) : undefined
    return () => { document.removeEventListener('keydown', esc, true); clearTimeout(longest) }
  }, [phase])

  useEffect(() => () => { clearTimeout(quiet.current); if (phaseRef.current !== 'off') listen(null) }, [room])

  const toggle = () => {
    if (phase !== 'off') { stop(); return }
    setPhase('starting')
    listen(room)
  }

  return { state, phase, heard, toggle }
}
