import { Check, Copy, FileText, LoaderCircle, Paperclip, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ChatAttachmentPreviewDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { uiLanguage } from '../i18n.js'
import { threadWords } from '../lib/threadLang.js'
import { mentionChips, type Callable } from '../lib/mentionHelp.js'
import { Avatar, avatarFace } from './Avatar.js'
import { InviteCard, inviteLinks } from './InviteCard.js'

export const PASTED = 'Pasted text.txt'
const kilobytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KB`

export function ChatAttachment({ id, onRemove, disabled = false, lang = uiLanguage() }: { id: string; onRemove?(): void; disabled?: boolean; lang?: 'ko' | 'en' }) {
  const words = threadWords(lang).attachment
  const [preview, setPreview] = useState<ChatAttachmentPreviewDto | null>(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState<'' | 'unavailable' | 'video'>('')
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const name = preview?.name ?? id.slice(37)
  useEffect(() => {
    let active = true
    let objectUrl = ''
    void api.chatAttachmentPreview(id).then(value => {
      if (!active) return
      setPreview(value)
      if (value.data && value.mime) {
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(value.data)], { type: value.mime }))
        setUrl(objectUrl)
      }
    }).catch(() => { if (active) setError('unavailable') })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [id])
  const text = preview?.text
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return <div className={`chat-file-card${url ? ' media' : ''}`} data-testid="chat-file-card">
    {(onRemove || text !== undefined) && <div className="chat-file-actions">
      {text !== undefined && <button type="button" className="chat-file-action" data-testid="chat-file-copy" aria-label={words.copy(name)} title={copied ? words.copied : words.copy(name)} disabled={disabled} onClick={() => {
        setCopied(false)
        setCopyFailed(false)
        void window.engram.chatAttachmentCopy(id).then(() => setCopied(true), () => setCopyFailed(true))
      }}>{copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}</button>}
      {onRemove && <button type="button" className="chat-file-action" aria-label={words.remove(name)} disabled={disabled} onClick={onRemove}><X size={13} aria-hidden /></button>}
    </div>}
    {copied && <span className="sr-only" role="status">{words.copied}</span>}
    {copyFailed && <small role="alert">{words.copyFailed}</small>}
    {url && preview?.mime?.startsWith('image/') && <img src={url} alt={name} loading="lazy" />}
    {url && preview?.mime?.startsWith('video/') && <video src={url} controls preload="metadata" aria-label={name} onError={() => setError('video')} />}
    {text !== undefined ? <details><summary><FileText size={19} aria-hidden /><span><strong>{name === PASTED ? text.trim().split('\n')[0]?.slice(0, 70) || name : name}</strong><small>{name === PASTED ? words.pasted : name} · {words.read}</small></span></summary><pre>{text}</pre>{preview?.truncated && <small>{words.limited}</small>}</details> : <div className="chat-file-label">{!preview && !error ? <LoaderCircle size={18} className="spin" aria-label={words.loadingLabel} /> : !url && <Paperclip size={18} aria-hidden />}<span><strong>{name}</strong><small>{error ? words[error] : preview ? kilobytes(preview.size) : words.loading}</small></span></div>}
  </div>
}

const MentionChip = ({ one, text }: { one: Callable; text: string }) => <span className="chat-mention" data-testid="mention-chip"><span className="chat-mention-at">@<Avatar name={one.name} seed={one.id} {...avatarFace(one.avatar)} size={20} /></span>{text.slice(1)}</span>

export const MentionText = ({ text, roster }: { text: string; roster: readonly Callable[] }) => <>{mentionChips(text, roster).map((part, index) => part.one ? <MentionChip key={index} one={part.one} text={part.text} /> : part.text)}</>

export function UserMessage({ text, attachments = [], lang = uiLanguage(), roster = [] }: { text: string; attachments?: string[]; lang?: 'ko' | 'en'; roster?: readonly Callable[] | undefined }) {
  const suffix = `Attached: ${attachments.map(id => id.slice(37)).join(', ')}`
  const { text: visible, links } = inviteLinks(attachments.length && text.endsWith(suffix) ? text.slice(0, -suffix.length).trimEnd() : text)
  return <>{visible && <span className="chat-user-text"><MentionText text={visible} roster={roster} /></span>}{links.length > 0 && <div className="chat-file-list">{links.map(link => <InviteCard key={link} link={link} />)}</div>}{attachments.length > 0 && <div className="chat-file-list" aria-label={threadWords(lang).attachment.list}>{attachments.map(id => <ChatAttachment key={id} id={id} lang={lang} />)}</div>}</>
}
