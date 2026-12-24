import { useEffect, useRef, useState } from 'react'
import type { SpeechCause, SpeechState } from '../../../shared/types.js'
import { uiLanguage } from '../i18n.js'

let known: Promise<SpeechState> | undefined
const speechState = (): Promise<SpeechState> => known ??= window.engram.speechState().catch(() => 'unavailable' as const)
const listen = (room: string | null): void => { void window.engram.speechListen(room, uiLanguage() === 'ko').catch(() => undefined) }

type Listening = 'off' | 'starting' | 'on'

export function useListening(room: string) {
  const [state, setState] = useState<SpeechState>('unavailable')
  const [phase, setPhase] = useState<Listening>('off')
  const [heard, setHeard] = useState('')
  const [fetched, setFetched] = useState<number | null>(null)
  const [failed, setFailed] = useState<SpeechCause | null>(null)
  const phaseRef = useRef(phase)
  phaseRef.current = phase

  const stop = () => {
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
      if (event.room === room && !event.pill) { setPhase('on'); setState('ready') }
      else if (phaseRef.current !== 'off') { setPhase('off'); setHeard('') }
      return
    }
    if (event.type === 'speech:fetch') { setFetched(event.percent); return }
    if (event.type === 'speech:failed') {
      if (event.room === room && !event.pill && phaseRef.current !== 'off') { setPhase('off'); setFailed(event.cause) }
      return
    }
    if (event.type !== 'speech:heard' || event.room !== room || phaseRef.current === 'off') return
    setHeard(event.final ? '' : event.text)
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
    return () => document.removeEventListener('keydown', esc, true)
  }, [phase])

  useEffect(() => () => { if (phaseRef.current !== 'off') listen(null) }, [room])

  const toggle = () => {
    if (phase !== 'off') { stop(); return }
    setFailed(null)
    setPhase('starting')
    listen(room)
  }

  return { state, phase, heard, toggle, failed, fetched: phase === 'starting' ? fetched : null }
}
