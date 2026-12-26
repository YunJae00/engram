import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { Mic } from 'lucide-react'
import { botThreads } from '../lib/botThreadsLive.js'
import { useListening } from '../lib/useListening.js'
import { t } from '../i18n.js'
import { ChatComposer, type Mentionable } from './ChatComposer.js'
import type { ChatAttachmentDto } from '../../../shared/types.js'
import { ActivityLine } from './ActivityLine.js'
import type { Activity } from '../lib/sentTurn.js'

interface Props {
  botId: string
  initialDraft: string
  busy: boolean
  placeholder: string
  notice?: ReactNode
  activity: Activity | null
  roster?: readonly Mentionable[]
  onMentionOpen?(): void
  dropZone?: RefObject<HTMLElement | null>
  onSend(message: string, attachments: ChatAttachmentDto[]): void
  onStop(): void
}

export function BotComposer({ botId, initialDraft, busy, placeholder, notice, activity, roster, onMentionOpen, dropZone, onSend, onStop }: Props) {
  const [value, setValue] = useState(initialDraft)
  const attachments = useSyncExternalStore(botThreads.subscribe, () => botThreads.thread(botId).attachments)
  const valueRef = useRef(value)
  const voice = useListening(botId)
  const listening = voice.phase !== 'off'
  const micLabel = voice.fetched !== null ? t('setup.fetching', { percent: voice.fetched }) : t(voice.phase === 'off' ? 'speech.listen' : voice.phase === 'starting' ? 'speech.preparing' : 'speech.stop')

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
    if (listening || (!message && !attachments.length)) return false
    onSend(message, attachments)
    return true
  }

  return (
    <div className="bots-write">
      <ActivityLine now={activity} />
      <ChatComposer
        testId="bots-input"
        autoFocus
        putBack={putBack}
        value={listening && voice.heard ? voice.heard : value}
        readOnly={listening}
        placeholder={placeholder}
        maxLength={2000}
        busy={busy}
        canQueue
        notice={voice.failed ? <span role="alert" data-testid="bots-input-mic-failed">{t(`speech.failed.${voice.failed}`)}</span> : notice}
        {...(roster ? { roster } : {})}
        {...(onMentionOpen ? { onMentionOpen } : {})}
        {...(dropZone ? { dropZone } : {})}
        attachments={attachments}
        onAttachmentsChange={(next) => botThreads.setAttachments(botId, next)}
        onChange={change}
        onSend={send}
        onStop={onStop}
        tools={voice.state !== 'unavailable' && <button type="button" className="chat-add-button chat-mic" data-testid="bots-input-mic" data-phase={voice.phase} aria-pressed={voice.phase === 'on'} aria-busy={voice.phase === 'starting'} aria-label={micLabel} title={micLabel} onClick={voice.toggle}><Mic size={17} aria-hidden /></button>}
      />
    </div>
  )
}
