import { ArrowDown } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ListRow, ListRows } from 'core'
import { isRoom, stateTurn, type RoomState } from '../../../shared/rooms.js'
import type { BotDto, ChatAttachmentDto, RoomJobsDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { resendFailed, sendBotMessage } from '../lib/attachments.js'
import { chatTrouble } from '../lib/connectionStatus.js'
import { useShellState } from '../state-slices.js'
import { threadLang, threadT } from '../lib/threadLang.js'
import { useStickToBottom } from '../lib/useStickToBottom.js'
import { useLoadEarlier } from '../lib/useLoadEarlier.js'
import { botChannel, type BotMessage } from '../lib/botThreads.js'
import { botThreads, loadBotThread } from '../lib/botThreadsLive.js'
import { aimSent, roomWork, scrollSent, useSentTurn, type RoomWork } from '../lib/sentTurn.js'
import { BotMessages, type Speaker } from '../components/BotMessages.js'
import { roomPin, useReplied } from '../components/Choices.js'
import { DecisionCards, useGateOpen, useGateTask } from '../components/DecisionCards.js'
import { WorkChip, WorkPanel, useWorkPanel } from '../components/WorkPanel.js'
import { usePageShown, usePreviewFrames } from '../components/usePreviewFrames.js'
import { useCompactBrowser } from '../lib/useCompactBrowser.js'
import { WebPane } from '../components/WebPane.js'
import { PermissionCard, usePermissionCard } from '../components/PermissionCard.js'
import { BotComposer } from '../components/BotComposer.js'
import { BotEmpty } from '../components/BotEmpty.js'
import { BotName } from '../components/BotName.js'
import { TaskApprovals } from '../components/TaskApprovals.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import type { Mentionable } from '../components/ChatComposer.js'
import { awayMentioned, friendBotsOf, handleOf, withHandles } from '../lib/mentionHelp.js'
import { rowTime } from '../list/time.js'

function RoomHead({ row, naming, children }: { row: ListRow | undefined; naming?: { taken: readonly string[]; onNamed(): void }; children?: ReactNode }) {
  return <header className="room-head" data-testid="room-head">
    {row?.untitled && naming
      ? <BotName key={row.room} id={row.room} name={row.name} taken={naming.taken} naming onNamed={naming.onNamed} />
      : <span className="room-chip">
        {row && <Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={20} />}
        <strong>{row?.name ?? ''}</strong>
      </span>}
    {row?.kind === 'friend' && <small data-testid="room-status">{[t('list.friendBots', { owner: row.owner ?? '' }), t(row.connected ? 'room.friendOn' : 'room.friendOff'), ...!row.connected && row.seen ? [t('room.friendSeen', { time: rowTime(row.seen) })] : []].join(' · ')}</small>}
    {children}
  </header>
}

function useRoomWork(room: string): RoomWork {
  const [held, setHeld] = useState<{ room: string; jobs: RoomJobsDto }>()
  useEffect(() => {
    let live = true
    const load = () => void api.roomJobs(room).then(jobs => { if (live) setHeld({ room, jobs }) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [room])
  const thread = () => botThreads.thread(room)
  const { busy, workLines } = useSyncExternalStore(botThreads.subscribe, thread, thread)
  const jobs = held?.room === room ? held.jobs : undefined
  return useMemo(() => roomWork({ busy, workLines }, jobs, room), [busy, workLines, jobs, room])
}

function useBots(): BotDto[] {
  const [bots, setBots] = useState<BotDto[]>([])
  useEffect(() => {
    const load = () => void api.botsList().then(setBots).catch(() => undefined)
    load()
    return api.onEvent(event => { if (event.type === 'bots:changed') load() })
  }, [])
  return bots
}

function useRoster(room: string, bots: readonly BotDto[], rows: ListRows | null): Mentionable[] {
  const [ids, setIds] = useState<readonly string[]>([])
  useEffect(() => { void api.botsRoster(room).then(setIds).catch(() => undefined) }, [room, bots])
  return useMemo(() => withHandles([...bots.filter(bot => ids.includes(bot.id)), ...friendBotsOf(rows)]), [bots, ids, rows])
}

function MentionAway({ room, roster }: { room: string; roster: readonly Mentionable[] }) {
  const draft = useSyncExternalStore(botThreads.subscribeDraft, () => botThreads.thread(room).draft)
  const first = awayMentioned(draft, roster)
  return first ? <p className="chat-notice" role="status" data-testid="mention-away"><span>{t('composer.mentionAway', { name: handleOf(first) })}</span></p> : null
}

function ChatNotice() {
  const { engines, enginesDetected } = useShellState()
  const trouble = chatTrouble(engines, enginesDetected)
  if (!trouble) return null
  return <p className="chat-notice" role="status" data-testid="chat-notice" data-kind={trouble}>
    <span>{t(trouble === 'signIn' ? 'composer.signIn' : 'composer.offline')}</span>
    {trouble === 'signIn' && <button type="button" className="text-button" data-testid="chat-notice-act" onClick={() => void api.settingsOpen()}>{t('banner.login')}</button>}
  </p>
}

function BotRoom({ room, row, rows, onOpen }: { room: string; row: ListRow | undefined; rows: ListRows | null; onOpen?: (room: string) => void }) {
  const bots = useBots()
  const roster = useRoster(room, bots, rows)
  const poke = useCallback(() => { for (const one of roster) if (one.owner !== undefined) void api.friendPoke(one.id).catch(() => undefined) }, [roster])
  const names = useMemo(() => roster.map(handleOf), [roster])
  const zone = useRef<HTMLDivElement | null>(null)
  const resend = useCallback(() => void resendFailed(api, botThreads, room), [room])
  const bot = bots.find(one => one.id === room)
  const listRef = useRef<HTMLDivElement | null>(null)
  const thread = () => botThreads.thread(room)
  const work = useRoomWork(room), { busy } = work
  const { messages, loaded, draft, older } = useSyncExternalStore(botThreads.subscribe, thread, thread)
  const task = useGateTask(room)
  const permission = usePermissionCard(botChannel(room))
  const gate = useGateOpen(botChannel(room), permission)
  const pin = roomPin(messages, busy, task, useReplied(task, messages), gate, { draft, onPick: text => send(text, [], 'picked'), focusComposer: () => zone.current?.querySelector('textarea')?.focus() })
  const frames = usePreviewFrames(botChannel(room))
  const { compact, host } = useCompactBrowser(botChannel(room))
  const paged = usePageShown(botChannel(room))
  const panel = useWorkPanel(botChannel(room), frames, busy, compact, paged === 'side' || paged === 'full')
  const lang = threadLang(messages)
  const [opened, setOpened] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void loadBotThread(room).catch(() => undefined).then(() => { if (live) setOpened(room) })
    return () => { live = false }
  }, [room])
  const { away, toFoot } = useStickToBottom(listRef, messages.slice(older), room)
  useLoadEarlier(listRef, room, older)
  useSentTurn(room, listRef, messages)
  const openSent = (next: string, turn: string) => {
    aimSent(next, turn)
    if (next === room) scrollSent(room, listRef.current)
    else onOpen?.(next)
  }
  const send = (message: string, attachments: ChatAttachmentDto[] = [], choiceSource?: 'picked') => {
    if (message || attachments.length) void sendBotMessage(api, botThreads, room, message, attachments, choiceSource)
  }
  const stop = () => {
    const line = threadT(lang)('bubble.stopped')
    botThreads.stop(room, line, line)
    void api.chatAbort(botChannel(room)).catch(() => undefined)
  }
  const self: Speaker | undefined = bot ? { id: bot.id, name: bot.name, ...bot.avatar ? { avatar: bot.avatar } : {} } : row && { id: row.room, name: row.name, ...row.avatar ? { avatar: row.avatar } : {} }
  return <>
    <RoomHead row={row} naming={{ taken: bots.filter(one => one.id !== room).map(one => one.name.trim()), onNamed: () => zone.current?.querySelector('textarea')?.focus() }}><WorkChip panel={panel} lang={lang} /></RoomHead>
    <section className="room-body bots-main" ref={host}>
      <div className="bots-chat" ref={zone}>
        <div className="bots-thread conversation-thread" data-testid="bots-thread" data-room={room} ref={listRef}>
          {messages.length === 0 && loaded && !busy && bot && <BotEmpty bot={bot} />}
          <BotMessages firstKey={-older} scope={opened === room ? room : undefined} messages={messages} bots={bots} self={self} {...work} names={names} onResend={resend} onOpen={openSent} />
          <div className="room-foot">
            {away && <button type="button" className="room-jump" data-testid="room-jump" aria-label={t('room.toBottom')} title={t('room.toBottom')} onClick={toFoot}><ArrowDown size={16} aria-hidden /></button>}
            <div className="decision-pin">
              <DecisionCards botId={room} task={task} ask={pin.slot} gate={gate} questionShown={pin.questionShown} failureShown={pin.failureShown} />
              <PermissionCard lane={botChannel(room)} held={permission} />
            </div>
          </div>
        </div>
        <BotComposer botId={room} initialDraft={draft} busy={busy} placeholder={pin.slot?.options.length ? t('composer.choice') : t('bots.placeholder')} notice={<><MentionAway room={room} roster={roster} /><ChatNotice /></>} roster={roster} onMentionOpen={poke} dropZone={zone} onSend={send} onStop={stop} />
      </div>
      <WorkPanel panel={panel} busy={busy} lang={lang} />
      <WebPane key={botChannel(room)} channel={botChannel(room)} busy={busy} docked={panel.shown && !compact} onStop={stop} />
    </section>
  </>
}

function FriendRoom({ room, row }: { room: string; row: ListRow | undefined }) {
  const work = useRoomWork(room)
  const shown = () => botThreads.thread(room).messages
  const turns = useSyncExternalStore(botThreads.subscribe, shown, shown)
  const [local, setLocal] = useState<RoomState | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const zone = useRef<HTMLDivElement | null>(null)
  useEffect(() => { void api.friendPoke(room).catch(() => undefined) }, [room])
  useEffect(() => {
    let live = true
    const load = () => void api.roomTurns(room).then(next => { if (live) { botThreads.load(room, next); setOpened(room) } }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'room:changed' && event.room === room) load() })
    return () => { live = false; off() }
  }, [room])
  const messages = turns.filter(turn => !stateTurn(turn))
  useStickToBottom(listRef, messages, room)
  useSentTurn(room, listRef, messages)
  const tt = threadT(threadLang(turns))
  const last = turns.at(-1), state = local ?? (last && !last.turn ? stateTurn(last) : undefined)
  const asked = new Map(turns.filter(turn => turn.role === 'assistant' && turn.turn).map(turn => [turn.turn!, stateTurn(turn)]))
  const status = (message: BotMessage) => {
    const shown = message.role === 'user' && message.turn ? asked.get(message.turn) : undefined
    return shown && shown !== 'sent' && <p className="bubble-caption room-state" role="status" data-testid="room-state">{tt(`room.${shown}`)}</p>
  }
  const foot = state && state !== 'sent' && <p className="bubble-caption room-state" role="status" data-testid="room-state">{tt(`room.${state}`)}</p>
  const send = (text: string, attachments: readonly ChatAttachmentDto[]) => {
    if (!text && !attachments.length) return
    setLocal(null)
    botThreads.setDraft(room, '')
    botThreads.setAttachments(room, [])
    void api.roomSend(room, text, attachments.map(one => one.id))
  }
  return <>
    <RoomHead row={row} />
    <section className="room-body bots-main">
      <div className="bots-chat" ref={zone}>
        <div className="bots-thread conversation-thread" data-testid="room-thread" data-room={room} ref={listRef}>
          {messages.length === 0 && row && <div className="bot-empty" data-testid="friend-empty">
            <Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={72} />
            <h2 className="bot-empty-name">{row.name}</h2>
            <p className="bot-empty-label">{t(row.tells ? 'room.friendScope' : 'room.friendScopeNone', { owner: row.owner ?? '' })}</p>
          </div>}
          <BotMessages scope={opened === room ? room : undefined} messages={messages} self={row && { id: row.room, name: row.name, ...row.avatar ? { avatar: row.avatar } : {} }} {...work} after={status} foot={foot} />
          <div className="room-foot">
            <div className="decision-pin">
              <TaskApprovals botId={room} />
            </div>
          </div>
        </div>
        <BotComposer botId={room} initialDraft="" busy={false} placeholder={t('room.friendPlaceholder', { name: row?.name ?? '' })} notice={row?.connected === false && <p className="chat-notice" role="status" data-testid="friend-away"><span>{t('room.friendAway')}</span></p>} dropZone={zone} onSend={send} onStop={() => undefined} />
      </div>
    </section>
  </>
}

export function RoomView({ room, rows, onOpen }: { room: string; rows: ListRows | null; onOpen?: (room: string) => void }) {
  const row = rows?.people.flatMap(section => section.rows).find(one => one.room === room)
  return <div className="room-window bots-view" data-testid="room-view" data-kind={isRoom(room) ? 'friend' : 'bot'}>
    {isRoom(room) ? <FriendRoom room={room} row={row} /> : <BotRoom room={room} row={row} rows={rows} onOpen={onOpen} />}
  </div>
}
