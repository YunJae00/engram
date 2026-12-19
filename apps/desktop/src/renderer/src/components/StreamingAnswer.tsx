import { memo, useEffect, useRef, useState } from 'react'
import { Answer } from './Answer.js'
import { REVEAL_STEP_MS, nextReveal } from '../lib/streamReveal.js'
import type { Callable } from '../lib/mentionHelp.js'

export const StreamingAnswer = memo(function StreamingAnswer({ text, done, skipFiles = '', staleLinks = '', roster }: { text: string; done: boolean; skipFiles?: string; staleLinks?: string; roster?: readonly Callable[] | undefined }) {
  const wrote = useRef(!done)
  if (!done) wrote.current = true
  const [shown, setShown] = useState(text.length)
  const at = useRef(shown)
  useEffect(() => {
    if (!wrote.current || done) {
      at.current = text.length
      setShown(text.length)
      return
    }
    if (text.length < at.current) at.current = 0
    if (!at.current) {
      at.current = text.length
      setShown(text.length)
    }
    if (at.current >= text.length) return
    const timer = setInterval(() => {
      at.current = nextReveal(at.current, text.length, false)
      setShown(at.current)
      if (at.current >= text.length) clearInterval(timer)
    }, REVEAL_STEP_MS)
    return () => clearInterval(timer)
  }, [text, done])
  return <Answer text={text.slice(0, shown)} skipFiles={skipFiles} staleLinks={staleLinks} streaming={!done || shown < text.length} roster={roster} />
})
