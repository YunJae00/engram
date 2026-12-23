import { ArrowUp, Image, Paperclip, Plus, Square } from 'lucide-react'
import { botState } from '../../../shared/bot-state.js'
import { ChatAttachment, MentionText, PASTED } from './ChatAttachment.js'
import { forwardRef, memo, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ChatAttachmentDto } from '../../../shared/types.js'
import { ATTACHMENT_ACCEPT, IMAGE_ACCEPT, splitBatch } from '../../../shared/attachments.js'
import { carriedThrough, refusalText, withoutHeld } from '../lib/attachments.js'
import { t, type StringKey } from '../i18n.js'
import { enterSends, keyIsComposing, useComposingGuard } from '../lib/composing.js'
import { useAutoGrow } from '../lib/useAutoGrow.js'
import { useLeaving } from '../lib/useLeaving.js'
import { handleOf, mentionChips, mentionEdge, mentionMatches, mentionQuery, withMention, withoutMention, type Callable, type MentionSection } from '../lib/mentionHelp.js'
import { Avatar, avatarFace } from './Avatar.js'

const REFUSAL_MS = 4000
const SECTION: Record<MentionSection, StringKey> = { room: 'composer.mentionRoom', mine: 'list.mine', friend: 'composer.mentionFriends' }
const stateWord = (one: Callable): string => one.working ? t('composer.mentionWorking') : one.queued ? t('composer.mentionQueued', { n: one.queued }) : ''
export type Mentionable = Callable

interface Props {
  value: string
  placeholder: string
  maxLength: number
  busy: boolean
  canQueue?: boolean
  disabled?: boolean
  testId?: string
  autoFocus?: boolean
  readOnly?: boolean
  putBack?: boolean
  tools?: ReactNode
  notice?: ReactNode
  roster?: readonly Mentionable[]
  onMentionOpen?(): void
  dropZone?: RefObject<HTMLElement | null>
  attachments?: ChatAttachmentDto[]
  onAttachmentsChange?(next: ChatAttachmentDto[]): void
  onAttachingChange?(attaching: boolean): void
  onChange(value: string): void
  onSend(): boolean
  onStop(): void
}

export const ChatComposer = memo(
  forwardRef<HTMLTextAreaElement, Props>(function ChatComposer(
    { value, placeholder, maxLength, busy, canQueue = false, disabled = false, testId, autoFocus = false, readOnly = false, putBack = false, tools, notice, roster = [], onMentionOpen, dropZone, attachments = [], onAttachmentsChange, onAttachingChange, onChange, onSend, onStop },
    ref,
  ) {
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const fileRef = useRef<HTMLInputElement>(null)
    const attachingRef = useRef(false)
    const sent = useRef(false)
    const ime = useComposingGuard()
    const [attaching, setAttaching] = useState(false)
    const [refused, setRefused] = useState<string | null>(null)
    const [menu, setMenu] = useState(false)
    const [over, setOver] = useState(false)
    const [caret, setCaret] = useState(0)
    const [shut, setShut] = useState(-1)
    const [at, setAt] = useState(0)
    const [menuRef, menuBox] = useLeaving<HTMLDivElement>('--motion-fast'), [, mentionBox] = useLeaving<HTMLDivElement>('--motion-fast')
    const mirrorRef = useRef<HTMLDivElement>(null)
    const landing = useRef<number | null>(null)
    const asked = roster.length ? mentionQuery(value, caret) : null
    const matches = asked && asked.at !== shut ? mentionMatches(roster, asked.query) : []
    const chosen = Math.min(at, matches.length - 1)
    const none = !!asked && asked.at !== shut && !!asked.query && !matches.length
    const listed = matches.length > 0
    const handles = roster.map(handleOf), chipped = mentionChips(value, roster).some(part => part.one)
    const listId = useId(), optionId = (index: number) => `${listId}-option-${index}`
    useEffect(() => { if (listed) onMentionOpen?.() }, [listed])
    useImperativeHandle(ref, () => inputRef.current!)
    useAutoGrow(inputRef, value)
    useLayoutEffect(() => {
      const input = inputRef.current
      if (!putBack || !input || (document.activeElement !== input && document.activeElement !== document.body)) return
      input.focus(); input.select()
    }, [putBack, value])
    const attach = async (files: File[]): Promise<boolean> => {
      if (!onAttachmentsChange || (busy && !canQueue) || disabled || attachingRef.current || !files.length) return false
      const { kept, refused: out } = splitBatch(files, attachments.length)
      setRefused(out.length ? refusalText(out) : null)
      if (!kept.length) return false
      attachingRef.current = true
      setAttaching(true)
      onAttachingChange?.(true)
      const added: ChatAttachmentDto[] = []
      try {
        for (const file of kept) added.push(await window.engram.chatAttach(file.name, new Uint8Array(await file.arrayBuffer())))
      } catch { setRefused(t('composer.refused.failed')) }
      finally {
        if (added.length) onAttachmentsChange([...attachments, ...added])
        attachingRef.current = false
        setAttaching(false)
        onAttachingChange?.(false)
      }
      return added.length === files.length
    }
    const draft = useRef(value), carded = useRef<boolean[] | null>(null)
    if (carded.current && draft.current !== value) carded.current = carriedThrough(draft.current, value, carded.current)
    draft.current = value
    const attachDraft = async (text: string) => {
      if (attachingRef.current) return
      draft.current = text
      carded.current = Array<boolean>(text.length).fill(true)
      const taken = await attach([new File([text], PASTED, { type: 'text/plain' })])
      const held = carded.current
      carded.current = null
      if (taken) onChange(withoutHeld(draft.current, held))
    }
    const send = () => {
      if (sent.current || (busy && !canQueue) || disabled || attachingRef.current || (!value.trim() && !attachments.length)) return
      if (value.trim().length > maxLength) { setRefused(t('chat.tooLong')); return }
      sent.current = onSend()
      inputRef.current?.focus()
    }
    const stop = () => { onStop(); inputRef.current?.focus() }
    useEffect(() => { sent.current = false }, [value, attachments])

    const typed = !!value.trim() || attachments.length > 0
    const attachRef = useRef(attach)
    attachRef.current = attach
    useEffect(() => {
      if (!refused) return
      const timer = setTimeout(() => setRefused(null), REFUSAL_MS)
      return () => clearTimeout(timer)
    }, [refused])
    useEffect(() => {
      if (!menu) return
      menuRef.current?.querySelector('button')?.focus()
      const away = (event: PointerEvent) => { if (!menuRef.current?.parentElement?.contains(event.target as Node)) setMenu(false) }
      document.addEventListener('pointerdown', away)
      return () => document.removeEventListener('pointerdown', away)
    }, [menu])
    useEffect(() => {
      const zone = dropZone?.current
      if (!zone || !onAttachmentsChange) return
      let depth = 0
      const files = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')
      const enter = (event: DragEvent) => { if (files(event)) { depth++; setOver(true) } }
      const leave = (event: DragEvent) => { if (files(event) && --depth <= 0) { depth = 0; setOver(false) } }
      const hover = (event: DragEvent) => { if (files(event)) { event.preventDefault(); event.stopPropagation(); event.dataTransfer!.dropEffect = 'copy' } }
      const drop = (event: DragEvent) => {
        if (!files(event)) return
        event.preventDefault(); event.stopPropagation()
        depth = 0; setOver(false)
        void attachRef.current(Array.from(event.dataTransfer!.files))
      }
      zone.addEventListener('dragenter', enter); zone.addEventListener('dragleave', leave); zone.addEventListener('dragover', hover); zone.addEventListener('drop', drop)
      return () => { zone.removeEventListener('dragenter', enter); zone.removeEventListener('dragleave', leave); zone.removeEventListener('dragover', hover); zone.removeEventListener('drop', drop) }
    }, [dropZone, !onAttachmentsChange])
    useLayoutEffect(() => {
      if (landing.current === null) return
      inputRef.current?.setSelectionRange(landing.current, landing.current)
      landing.current = null
    }, [value])
    const mention = (name: string) => {
      const next = withMention(value, asked!.at, caret, name)
      landing.current = next.caret
      setCaret(next.caret)
      onChange(next.text)
    }
    const pickFiles = (accept: string) => {
      setMenu(false)
      if (!fileRef.current) return
      fileRef.current.accept = accept
      fileRef.current.click()
    }

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (ime.blocks(event)) {
        if (event.key === 'Enter' && !keyIsComposing(event.nativeEvent)) event.preventDefault()
        return
      }
      if (none && event.key === 'Escape') { event.preventDefault(); setShut(asked!.at); return }
      if (matches.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
        event.preventDefault()
        if (event.key === 'Escape') setShut(asked!.at)
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setAt((chosen + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
        else mention(handleOf(matches[chosen]!))
        return
      }
      const { selectionStart, selectionEnd } = event.currentTarget
      const cut = !readOnly && (event.key === 'Backspace' || event.key === 'Delete') && selectionStart === selectionEnd ? withoutMention(value, selectionStart, handles, event.key) : null
      if (cut) { event.preventDefault(); landing.current = cut.caret; setCaret(cut.caret); onChange(cut.text); return }
      if (event.key === 'Escape' && busy) { event.preventDefault(); onStop(); return }
      if (event.key !== 'Enter' || event.shiftKey) return
      event.preventDefault()
      if (enterSends(event)) send()
    }

    return (
      <div className="chat-write">
        {over && dropZone?.current && createPortal(<div className="room-drop" data-testid="room-drop"><span>{t('composer.dropHere')}</span></div>, dropZone.current)}
        {(matches.length > 0 || none) && <div ref={mentionBox} id={listId} className="mention-list" role="listbox" aria-label={t('composer.mention')} data-testid="mention-list">
          {none && <div role="option" aria-disabled="true" aria-selected="false" className="mention-none" data-testid="mention-none">{t('composer.mentionNone')}</div>}
          {matches.map((one, index) => <div key={one.id} role="presentation" className="mention-item">
            {one.section && one.section !== matches[index - 1]?.section && <div role="presentation" className="mention-head" data-testid="mention-head">{t(SECTION[one.section])}</div>}
            <button type="button" id={optionId(index)} role="option" aria-selected={index === chosen} aria-label={[one.name, one.role, stateWord(one)].filter(Boolean).join(', ')} data-testid="mention-option" data-section={one.section} onMouseDown={event => { event.preventDefault(); mention(handleOf(one)) }}>
              <span className="mention-face"><Avatar name={one.name} seed={one.id} {...avatarFace(one.avatar)} size={20} state={one.owner === undefined ? botState(one) : undefined} />{one.owner !== undefined ? <i className="list-dot" data-on={one.on || undefined} role="img" aria-label={t(one.on ? 'list.online' : 'list.offline')} /> : null}</span><span>{one.name}</span>{one.owner !== undefined ? <small className="mention-owner">{one.owner}</small> : stateWord(one) && <small className="mention-owner" data-testid="mention-state">{stateWord(one)}</small>}
            </button>
          </div>)}
        </div>}
        {notice}
        {attachments.length > 0 && <div className="chat-file-list" aria-label={t('composer.attachedFiles')}>{attachments.map(one => <ChatAttachment key={one.id} id={one.id} disabled={attaching || (busy && !canQueue) || disabled} onRemove={() => onAttachmentsChange?.(attachments.filter(file => file.id !== one.id))} />)}</div>}
        {refused && <p className="chat-attachment-error" role="alert" data-testid="composer-refused">{refused}</p>}
        <div className="chat-input">
        {chipped && <div ref={mirrorRef} className="chat-input-mirror" aria-hidden data-testid={testId ? `${testId}-chips` : undefined}><MentionText text={`${value} `} roster={roster} /></div>}
        <textarea
          ref={inputRef}
          data-chips={chipped || undefined}
          onScroll={event => { if (mirrorRef.current) mirrorRef.current.scrollTop = event.currentTarget.scrollTop }}
          data-testid={testId}
          autoFocus={autoFocus}
          readOnly={readOnly}
          rows={1}
          spellCheck={false}
          maxLength={onAttachmentsChange ? undefined : maxLength}
          placeholder={placeholder}
          value={value}
          onChange={(event) => {
            const next = event.target.value
            setCaret(event.target.selectionStart); setShut(-1); setAt(0); onChange(next)
            if (onAttachmentsChange && next.length > maxLength) void attachDraft(next)
          }}
          onSelect={(event) => {
            const box = event.currentTarget, edge = box.selectionStart === box.selectionEnd ? mentionEdge(value, box.selectionStart, caret, handles) : box.selectionStart
            if (edge !== box.selectionStart) box.setSelectionRange(edge, edge)
            setCaret(edge)
          }}
          onKeyDown={onKeyDown}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          aria-autocomplete={roster.length ? 'list' : undefined}
          aria-controls={matches.length || none ? listId : undefined}
          aria-activedescendant={matches.length ? optionId(chosen) : undefined}
          onPaste={event => {
            const files = Array.from(event.clipboardData.files)
            const text = event.clipboardData.getData('text/plain')
            if (!onAttachmentsChange || (!files.length && text.length < 2000 && text.split('\n').length < 20)) return
            event.preventDefault()
            event.stopPropagation()
            void attach(files.length ? files : [new File([text], PASTED, { type: 'text/plain' })])
          }}
        />
        </div>
        <div className="chat-write-footer">
          <div className="chat-write-tools">{onAttachmentsChange && <>
            <button type="button" className="chat-add-button" aria-label={t('composer.add')} title={t('composer.attachHint')} aria-haspopup="menu" aria-expanded={menu} data-testid={testId ? `${testId}-add` : undefined} disabled={attaching || (busy && !canQueue) || disabled} onClick={() => setMenu(open => !open)}><Plus size={18} aria-hidden /></button>
            {menu && <div ref={menuBox} className="chat-add-menu" role="menu" data-testid="composer-menu" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setMenu(false); inputRef.current?.focus() } }}>
              <button type="button" role="menuitem" data-testid="composer-add-file" onClick={() => pickFiles(ATTACHMENT_ACCEPT)}><Paperclip size={16} aria-hidden />{t('composer.attach')}</button>
              <button type="button" role="menuitem" data-testid="composer-add-photo" onClick={() => pickFiles(IMAGE_ACCEPT)}><Image size={16} aria-hidden />{t('composer.attachPhoto')}</button>
            </div>}
            <input ref={fileRef} type="file" hidden multiple accept={ATTACHMENT_ACCEPT} data-testid={testId ? `${testId}-files` : undefined} onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void attach(files) }} />
          </>}{tools}</div>
          {busy && <button type="button" className="chat-send-btn bubble-stop" data-testid={testId ? `${testId}-stop` : undefined} aria-label={t('bubble.stop')} title={t('bubble.stop')} onClick={stop}><Square size={11} strokeWidth={2.5} fill="currentColor" aria-hidden /></button>}
          {(!busy || (canQueue && typed)) && <button type="button" className="chat-send-btn" data-testid={testId ? `${testId}-send` : undefined} aria-label={busy ? t('composer.queue') : t('chat.send')} title={busy ? t('composer.queueHint') : undefined} disabled={disabled || attaching || !typed} onClick={send}><ArrowUp size={17} strokeWidth={2.4} aria-hidden /></button>}
        </div>
        {attaching && <span className="chat-attachment-status" role="status">{t('composer.attaching')}</span>}
      </div>
    )
  }),
)
