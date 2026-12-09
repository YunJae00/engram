import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { botThreads } from '../lib/botThreadsLive.js'
import { ChatComposer } from './ChatComposer.js'
import type { ChatAttachmentDto } from '../../../shared/types.js'

interface Props {
  botId: string
  initialDraft: string
  busy: boolean
  placeholder: string
  onSend(message: string, attachments: ChatAttachmentDto[]): void
  onStop(): void
}

export function BotComposer({ botId, initialDraft, busy, placeholder, onSend, onStop }: Props) {
  const [value, setValue] = useState(initialDraft)
  const attachments = useSyncExternalStore(botThreads.subscribe, () => botThreads.thread(botId).attachments)
  const valueRef = useRef(value)

  useEffect(() => {
    if (initialDraft === valueRef.current) return
    valueRef.current = initialDraft
    setValue(initialDraft)
  }, [initialDraft, busy])

  useEffect(() => {
    const sync = () => {
      const draft = botThreads.thread(botId).draft
      if (draft === valueRef.current) return
      valueRef.current = draft
      setValue(draft)
    }
    const offDraft = botThreads.subscribeDraft(sync)
    const off = botThreads.subscribe(sync)
    return () => { offDraft(); off() }
  }, [botId])

  const putBack = useSyncExternalStore(botThreads.subscribeDraft, () => !!botThreads.thread(botId).restored)

  const change = (next: string) => {
    valueRef.current = next
    setValue(next)
    botThreads.setDraft(botId, next)
  }

  const send = () => {
    const message = value.trim()
    if (!message && !attachments.length) return
    onSend(message, attachments)
  }

  return (
    <div className="bots-write">
      <ChatComposer
        testId="bots-input"
        autoFocus
        putBack={putBack}
        value={value}
        placeholder={placeholder}
        maxLength={2000}
        busy={busy}
        canQueue
        attachments={attachments}
        onAttachmentsChange={(next) => botThreads.setAttachments(botId, next)}
        onChange={change}
        onSend={send}
        onStop={onStop}
      />
    </div>
  )
}
