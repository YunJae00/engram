import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { botThreads, selectBot } from '../lib/botThreadsLive.js'
import { ChatComposer } from './ChatComposer.js'
import { t } from '../i18n.js'
import { BotFace } from './Icon.js'
import type { BotDto, ChatAttachmentDto } from '../../../shared/types.js'
import { BotAvatar, useAvatarTheme } from './BotAvatar.js'
import { chatMessage, sendBotMessage } from '../lib/attachments.js'

export function BotWelcome() {
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [attachments, setAttachments] = useState<ChatAttachmentDto[]>([])
  const [attaching, setAttaching] = useState(false)
  const pending = useRef(false)
  const [primary, setPrimary] = useState<BotDto | null>(null)
  const theme = useAvatarTheme()
  useEffect(() => {
    let alive = true, request = 0
    const load = () => {
      const mine = ++request
      void api.botsList().then(bots => { if (alive && mine === request) setPrimary(bots.find(bot => bot.primary === true) ?? null) }).catch(() => undefined)
    }
    load()
    const off = api.onEvent(event => { if (event.type === 'bots:changed') load() })
    return () => { alive = false; off() }
  }, [])
  const send = async () => {
    const message = chatMessage(draft, attachments)
    if (!message || pending.current || attaching) return
    pending.current = true
    setCreating(true)
    setError('')
    try {
      const bot = await api.botCreate({ name: t('bots.untitled'), purpose: '' })
      const sending = sendBotMessage(api, botThreads, bot.id, draft, attachments)
      selectBot(bot.id)
      setDraft('')
      setAttachments([])
      await sending
    } catch (cause) { setError(String(cause)) }
    finally { pending.current = false; setCreating(false) }
  }
  return <section className="bot-welcome" data-testid="bot-welcome">
    <div className="bot-welcome-space"><div className="bot-welcome-mark" aria-hidden><span />{primary ? <div><BotAvatar id={primary.id} override={primary.avatar} primary size={64} state="idle" theme={theme} /></div> : <BotFace size={38} />}</div></div>
    <ChatComposer value={draft} onChange={setDraft} onSend={() => void send()} onStop={() => undefined}
      placeholder={t('welcome.placeholder')} maxLength={2000} busy={false} disabled={creating} testId="welcome-input" autoFocus attachments={attachments} onAttachmentsChange={setAttachments} onAttachingChange={setAttaching} />
    {error && <p role="alert">{error}</p>}
  </section>
}
