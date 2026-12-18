import { Check, Copy, UserPlus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LINK_TEXT } from '../../../../../../packages/core/src/friend-invite-text.js'
import { t } from '../i18n.js'

export function inviteLinks(text: string): { text: string; links: string[] } {
  const links = [...new Set(text.match(LINK_TEXT) ?? [])]
  if (!links.length) return { text, links }
  return { text: text.replace(LINK_TEXT, '').split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim(), links }
}

export function InviteCard({ link, pass = false }: { link: string; pass?: boolean }) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = () => { setFailed(false); void window.engram.copyText(link).then(() => setCopied(true), () => setFailed(true)) }
  return <div className="chat-file-card invite-card" data-testid="invite-card">
    <div className="chat-file-label"><UserPlus size={18} aria-hidden /><span><strong>{t('invite.title')}</strong>{pass && <small>{t('invite.pass')}</small>}</span></div>
    <button type="button" className="invite-copy" data-testid="invite-copy" aria-label={t('invite.copy')} onClick={copy}>{copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}<span role={copied ? 'status' : undefined}>{copied ? t('invite.copied') : t('invite.copy')}</span></button>
    {failed && <small role="alert">{t('answer.copyFailed')}</small>}
  </div>
}
