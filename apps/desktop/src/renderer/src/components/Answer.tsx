import { memo, useEffect, useRef, useState, type MouseEvent } from 'react'
import { answerFiles, answerHtml, answerText, streamParts } from '../markdown.js'
import { AnswerFiles } from './AnswerFiles.js'
import { Copy, Check } from 'lucide-react'
import { answerSites, SiteIcon } from './SiteIcon.js'
import { t } from '../i18n.js'
import { InviteCard, inviteLinks } from './InviteCard.js'
import type { Callable } from '../lib/mentionHelp.js'

const COPIED_MS = 1800

export const Answer = memo(function Answer({ text: rawText, compact = false, streaming = false, skipFiles = '', staleLinks = '', roster = [] }: { text: string; compact?: boolean; streaming?: boolean; skipFiles?: string; staleLinks?: string; roster?: readonly Callable[] | undefined }) {
  const text = answerText(rawText)
  const { text: filed, files: linked } = answerFiles(text, staleLinks)
  const { text: body, links } = inviteLinks(filed)
  const files = skipFiles ? linked.filter(file => !skipFiles.split('\n').includes(file.id)) : linked
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [codeCopied, setCodeCopied] = useState<HTMLElement | null>(null)
  const shown = useRef<HTMLDivElement>(null)
  const sites = compact ? [] : answerSites(text)
  const urls = sites.map(site => site.url)
  const parts = streaming ? streamParts(body) : null
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  useEffect(() => {
    if (!codeCopied) return
    codeCopied.dataset['copied'] = 'true'
    const timer = setTimeout(() => setCodeCopied(null), COPIED_MS)
    return () => { clearTimeout(timer); delete codeCopied.dataset['copied'] }
  }, [codeCopied])
  const copy = (text: string, html: string | undefined, done: () => void) => {
    void window.engram.copyText(text, html).then(() => { done(); setError('') }).catch(() => setError(t('answer.copyFailed')))
  }
  const copyAnswer = () => {
    const rendered = shown.current
    if (!rendered) return
    const html = rendered.cloneNode(true) as HTMLElement
    for (const head of html.querySelectorAll('.answer-code-head')) head.remove()
    copy(rendered.innerText.trim(), html.innerHTML, () => setCopied(true))
  }
  const open = (event: MouseEvent<HTMLDivElement>) => {
    const codeButton = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-copy-code]') : null
    if (codeButton) { copy(codeButton.closest('.answer-code')?.querySelector('pre code')?.textContent ?? '', undefined, () => setCodeCopied(codeButton)); return }
    const link = event.target instanceof Element ? event.target.closest('a')?.getAttribute('href') : null
    if (!link?.startsWith('engram-artifact:')) return
    event.preventDefault()
    event.stopPropagation()
    setError('')
    try { window.dispatchEvent(new CustomEvent('engram:open-artifact', { detail: decodeURIComponent(link.slice('engram-artifact:'.length)) })) }
    catch { setError(t('answer.badLink')) }
  }
  return <>{parts
    ? <div className="bubble-msg-body" onClick={open}>{parts.settled && <div dangerouslySetInnerHTML={{ __html: answerHtml(parts.settled, urls, roster) }} />}{parts.tail.trim() && <div className="stream-open" dangerouslySetInnerHTML={{ __html: answerHtml(parts.tail, urls, roster) }} />}</div>
    : body.trim() && <div ref={shown} className="bubble-msg-body" onClick={open} dangerouslySetInnerHTML={{ __html: answerHtml(body, urls, roster) }} />}{!streaming && links.length > 0 && <div className="chat-file-list">{links.map(link => <InviteCard key={link} link={link} pass />)}</div>}{!streaming && files.length > 0 && <AnswerFiles files={files} />}{!streaming && sites.length > 0 && <div className="answer-sites" aria-label={t('answer.sites')}>{sites.map(site => <a className="answer-site" key={site.origin} href={site.url} target="_blank" rel="noopener noreferrer" title={site.url}><SiteIcon origin={site.origin} /><span>{site.label}</span></a>)}</div>}{!compact && !streaming && body.trim() && <div className="answer-actions"><button onClick={copyAnswer} {...copied ? { 'data-copied': 'true' } : {}} aria-label={t('answer.copy')} title={t('answer.copy')}>{copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}</button>{(copied || codeCopied) && <span role="status">{t('error.copied')}</span>}</div>}{error && <p role="alert">{error}</p>}</>
})
