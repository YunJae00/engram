import { ArrowDown, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ListRow, ListRows } from 'core'
import { isRoom, stateTurn, type RoomState } from '../../../shared/rooms.js'
import type { BotDto, ChatAttachmentDto, RoomJobsDto, RoomLineDto } from '../../../shared/types.js'
import { isGroupRoom } from '../../../../../../packages/core/src/group-shape.js'
import { nameList, seatsOf } from '../lib/roomLines.js'
import { MemberStrip } from '../components/MemberStrip.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { resendFailed, sendBotMessage } from '../lib/attachments.js'
import { chatTrouble } from '../lib/connectionStatus.js'
import { useShellState } from '../state-slices.js'
import { threadLang, threadT, type ThreadLang } from '../lib/threadLang.js'
import { useStickToBottom } from '../lib/useStickToBottom.js'
import { useLoadEarlier } from '../lib/useLoadEarlier.js'
import { botChannel, type BotMessage } from '../lib/botThreads.js'
import { placeOf } from '../../../shared/place.js'
import { botThreads, loadBotThread } from '../lib/botThreadsLive.js'
import { roomWork, type RoomWork } from '../lib/sentTurn.js'
import { BotMessages, replyQuote, type Speaker } from '../components/BotMessages.js'
import { Choices, PastChoices } from '../components/Choices.js'
import { DecisionMotion } from '../components/DecisionMotion.js'
import { pastOptions } from '../../../shared/task-waits.js'
import { useRoomDecision } from '../lib/useRoomDecision.js'
import { SeatTabs, WorkChip, WorkPanel, useWorkPanel, watchedLane, type Seat } from '../components/WorkPanel.js'
import { ChatFiles, openFile, useDocTabs } from '../lib/docTabs.js'
import { linkedFiles } from '../markdown.js'
import { usePageShown, usePreviewFrames } from '../components/usePreviewFrames.js'
import { useCompactBrowser } from '../lib/useCompactBrowser.js'
import { WebPane } from '../components/WebPane.js'
import { ThreadAsks } from '../components/ThreadAsks.js'
import { PermissionCard } from '../components/PermissionCard.js'
import { BotComposer } from '../components/BotComposer.js'
import { BotEmpty } from '../components/BotEmpty.js'
import { BotName } from '../components/BotName.js'
import { TaskApprovals } from '../components/TaskApprovals.js'
import { Avatar, avatarFace } from '../components/Avatar.js'
import { ScreenMark } from '../components/ScreenMark.js'
import { useScreenLanes } from '../lib/screenLanes.js'
import { webPane } from '../lib/webPane.js'
import type { Mentionable } from '../components/ChatComposer.js'
import { friendBotsOf, handleOf, mentionNotices, withHandles } from '../lib/mentionHelp.js'
import { rowTime } from '../list/time.js'
import { botState, roomScreens } from '../../../shared/bot-state.js'
import { rowLabel } from '../list/rowLine.js'
import { ProfileSheet } from '../list/Sheets.js'

function RoomHead({ row, naming, children }: { row: ListRow | undefined; naming?: { taken: readonly string[]; onNamed(): void }; children?: ReactNode }) {
  const screens = useScreenLanes(), screen = !!row && screens.includes(botChannel(row.room))
  const [profile, setProfile] = useState(false)
  const Chip = row && row.kind !== 'group' ? 'button' : 'span'
  return <header className="room-head" data-testid="room-head">
    {row?.untitled && naming
      ? <BotName key={row.room} id={row.room} name={row.name} taken={naming.taken} onNamed={naming.onNamed} />
      : <Chip className="room-chip" title={row?.kind === 'bot' ? rowLabel(row) : undefined} {...Chip === 'button' ? { type: 'button' as const, onClick: () => setProfile(true) } : {}}>
        {row && <span className="room-face"><Avatar name={row.name} seed={row.room} {...avatarFace(row.avatar)} size={20} state={row.kind === 'bot' ? botState(row) : undefined} />{row.kind === 'bot' && screen && <ScreenMark />}</span>}
        <strong>{row?.name ?? ''}</strong>
      </Chip>}
    {profile && row && <ProfileSheet row={row} onClose={() => setProfile(false)} onChat={() => setProfile(false)} />}
    {row?.kind === 'friend' && <small data-testid="room-status">{[t('list.friendBots', { owner: row.owner ?? '' }), t(row.connected ? 'room.friendOn' : 'room.friendOff'), ...!row.connected && row.seen ? [t('room.friendSeen', { time: rowTime(row.seen) })] : []].join(' · ')}</small>}
    {children}
  </header>
}

function useRoomWork(room: string): RoomWork & { speaking: boolean; partLines: Record<string, readonly string[]> } {
  const [jobs, setJobs] = useState<RoomJobsDto>({ jobs: [] })
  useEffect(() => {
    let live = true
    const load = () => void api.roomJobs(room).then(next => { if (live) setJobs(next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'tasks:changed') load() })
    return () => { live = false; off() }
  }, [room])
  const thread = () => botThreads.thread(room)
  const { busy, workLines, waiting, guest } = useSyncExternalStore(botThreads.subscribe, thread, thread)
  const { threads } = useSyncExternalStore(botThreads.subscribe, botThreads.getSnapshot, botThreads.getSnapshot)
  const receivers = jobs.jobs.flatMap(job => job.parts.flatMap(part => part.state === 'running' && part.receiver ? [part.receiver.id] : []))
  const partKey = JSON.stringify(receivers.map(id => [id, threads[id]?.workLines ?? []]))
  const partLines = useMemo(() => Object.fromEntries(JSON.parse(partKey) as [string, string[]][]), [partKey])
  return useMemo(() => ({ ...roomWork({ busy: busy && !guest, workLines }, jobs, room), waiting, speaking: busy, partLines }), [busy, workLines, waiting, guest, jobs, room, partLines])
}

function useRoomLine(room: string): RoomLineDto {
  const [line, setLine] = useState<RoomLineDto>({ next: [], away: [] })
  useEffect(() => {
    let live = true
    const load = () => void api.roomLine(room).then(next => { if (live) setLine(next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'inbox:changed' || event.type === 'bot:working' || event.type === 'chat:done') load() })
    return () => { live = false; off() }
  }, [room])
  return line
}

function RoomFoot({ line, waiting, names, lang, onOpen }: { line: RoomLineDto; waiting: readonly string[]; names: ReadonlyMap<string, string>; lang: ReturnType<typeof threadLang>; onOpen?: ((room: string) => void) | undefined }) {
  const tt = threadT(lang)
  const next = line.next.filter(id => !line.away.includes(id))
  return <div className="room-lines">
    {next.length > 0 && <p role="status" data-testid="room-next">{tt('group.next', { names: nameList(next, names) })}</p>}
    {line.away.map(id => <p key={id} role="status" data-testid="room-away">{tt('group.busyElsewhere', { name: names.get(id) ?? '' })}</p>)}
    {waiting.map(id => <button key={id} type="button" className="room-waiting text-button" data-testid="room-waiting" onClick={() => onOpen?.(id)}>{tt('group.waiting', { name: names.get(id) ?? '' })}</button>)}
  </div>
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

const EVERYONE_FROM = 3

function useRoster(room: string, bots: readonly BotDto[], rows: ListRows | null, seats: readonly string[] | undefined): Mentionable[] {
  const [ids, setIds] = useState<readonly string[]>([])
  useEffect(() => { void api.botsRoster(room).then(setIds).catch(() => undefined) }, [room, bots])
  return useMemo(() => {
    const states = new Map((rows?.people[0]?.rows ?? []).map(one => [one.room, one]))
    const mine: Mentionable[] = bots.filter(bot => ids.includes(bot.id)).map(bot => { const state = states.get(bot.id); return { ...bot, section: seats?.includes(bot.id) ? 'room' : 'mine', ...bot.label?.trim() ? { role: bot.label.trim() } : {}, ...state?.working ? { working: true } : {}, ...state?.queued ? { queued: state.queued } : {} } })
    const order = (one: Mentionable) => seats?.includes(one.id) ? seats.indexOf(one.id) : Infinity
    const everyone: Mentionable[] = seats && seats.length >= EVERYONE_FROM ? [{ id: 'everyone', name: t('composer.mentionAll'), section: 'room', everyone: true }] : []
    return withHandles([...everyone, ...mine.sort((a, b) => order(a) - order(b)), ...friendBotsOf(rows).map(one => ({ ...one, section: 'friend' as const }))])
  }, [bots, ids, rows, seats])
}

function MentionAway({ room, roster, group }: { room: string; roster: readonly Mentionable[]; group: boolean }) {
  const draft = useSyncExternalStore(botThreads.subscribeDraft, () => botThreads.thread(room).draft)
  const { away, invite, busy } = mentionNotices(draft, roster, group)
  return <>
    {away && <p className="chat-notice" role="status" data-testid="mention-away"><span>{t('composer.mentionAway', { name: handleOf(away) })}</span></p>}
    {invite && <p className="chat-notice" role="status" data-testid="mention-invite"><span>{t('composer.mentionInvite', { name: handleOf(invite) })}</span></p>}
    {busy && <p className="chat-notice" role="status" data-testid="mention-busy"><span>{t('composer.mentionBusy', { name: handleOf(busy) })}</span></p>}
  </>
}

function ReplyNotice({ room, messages, bots, self, lang }: { room: string; messages: readonly BotMessage[]; bots: readonly BotDto[]; self: Speaker | undefined; lang: ThreadLang }) {
  const re = useSyncExternalStore(botThreads.subscribe, () => botThreads.thread(room).reply)
  const quote = re ? replyQuote(messages, re, bots, self, lang) : undefined
  if (!quote) return null
  return <p className="chat-notice" role="status" data-testid="reply-compose">
    <span className="reply-compose-to">{t('reply.to', { name: quote.name })}</span><span className="reply-compose-text">{quote.text}</span>
    <button type="button" className="chat-file-action" data-testid="reply-cancel" aria-label={t('reply.cancel')} title={t('reply.cancel')} onClick={() => botThreads.replyTo(room, undefined)}><X size={13} aria-hidden /></button>
  </p>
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
  const roster = useRoster(room, bots, rows, isGroupRoom(room) ? seatsOf(row) : undefined)
  const poke = useCallback(() => { for (const one of roster) if (one.owner !== undefined) void api.friendPoke(one.id).catch(() => undefined) }, [roster])
  const names = useMemo(() => roster.map(handleOf), [roster])
  const zone = useRef<HTMLDivElement | null>(null)
  const resend = useCallback(() => void resendFailed(api, botThreads, room), [room])
  const reply = useCallback((id: string) => { botThreads.replyTo(room, id); zone.current?.querySelector('textarea')?.focus() }, [room])
  const bot = bots.find(one => one.id === room)
  const listRef = useRef<HTMLDivElement | null>(null)
  const thread = () => botThreads.thread(room)
  const work = useRoomWork(room), { busy, speaking } = work
  const { messages, loaded, draft, older } = useSyncExternalStore(botThreads.subscribe, thread, thread)
  const { decision, shown, answer } = useRoomDecision(room, messages, busy)
  const laneOf = () => thread().lane ?? botChannel(room)
  const latest = useSyncExternalStore(botThreads.subscribe, laneOf, laneOf)
  const here = roomScreens(useScreenLanes(), room)
  const [watched, watch] = useState<{ room: string; lane: string }>()
  const lane = watchedLane(here, latest, watched?.room === room ? watched.lane : undefined)
  const frames = usePreviewFrames(lane)
  const { compact, host } = useCompactBrowser(lane)
  const paged = usePageShown(lane)
  const docs = useDocTabs(room)
  const panel = useWorkPanel(lane, frames, docs, busy, compact, paged === 'side' || paged === 'full')
  const lang = threadLang(messages)
  useEffect(() => {
    const open = (event: Event) => openFile(room, String((event as CustomEvent<string>).detail))
    window.addEventListener('engram:open-artifact', open)
    return () => window.removeEventListener('engram:open-artifact', open)
  }, [room])
  const [opened, setOpened] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void loadBotThread(room).catch(() => undefined).then(() => { if (live) setOpened(room) })
    return () => { live = false }
  }, [room])
  const { away, toFoot } = useStickToBottom(listRef, messages.slice(older), room)
  useLoadEarlier(listRef, room, older)
  const send = (message: string, attachments: ChatAttachmentDto[] = []) => {
    if (message || attachments.length) answer(message, text => void sendBotMessage(api, botThreads, room, text, attachments))
  }
  const stop = () => {
    const line = threadT(lang)('bubble.stopped')
    botThreads.stop(room, line, line)
    void api.chatAbort(botChannel(room)).catch(() => undefined).then(() => botThreads.stopEnded(room))
  }
  const group = isGroupRoom(room), line = useRoomLine(room), named = useMemo(() => new Map(bots.map(one => [one.id, one.name.trim()])), [bots])
  const seats = seatsOf(row)
  const screens: Seat[] = group ? here.flatMap(one => { const id = placeOf(one)?.botId, who = bots.find(bot => bot.id === id); return who ? [{ lane: one, id: who.id, name: who.name, avatar: who.avatar }] : [] }) : []
  const seat = (one: string) => watch({ room, lane: one })
  const self: Speaker | undefined = bot ? { id: bot.id, name: bot.name, ...bot.avatar ? { avatar: bot.avatar } : {} } : row && { id: row.room, name: row.name, ...row.avatar ? { avatar: row.avatar } : {} }
  return <>
    <RoomHead row={row} naming={{ taken: bots.filter(one => one.id !== room).map(one => one.name.trim()), onNamed: () => zone.current?.querySelector('textarea')?.focus() }}>{group && <MemberStrip room={room} seats={seats} bots={bots} rows={rows} onOpen={onOpen} screens={here} onWatch={one => { seat(one); webPane.open(one) }} />}<WorkChip panel={panel} lang={lang} /></RoomHead>
    <section className="room-body bots-main" ref={host}>
      <div className="bots-chat" ref={zone}>
        <div className="bots-thread conversation-thread" data-testid="bots-thread" data-room={room} ref={listRef}>
          {messages.length === 0 && loaded && !busy && (group ? <p className="bot-empty group-empty" data-testid="group-empty">{t('group.empty', { names: nameList(seats, named) })}</p> : bot && <BotEmpty bot={bot} />)}
          <BotMessages firstKey={-older} scope={opened === room ? room : undefined} messages={messages} bots={bots} self={self} {...work} names={names} onResend={resend} onReply={reply} after={message => <PastChoices options={pastOptions(messages, message, decision)} />} foot={line.next.length || line.away.length || work.jobs.waiting?.length ? <RoomFoot line={line} waiting={work.jobs.waiting ?? []} names={named} lang={lang} onOpen={onOpen} /> : undefined}>
            <DecisionMotion>
              <Choices decision={decision} scope={opened === room ? room : undefined} lang={lang} onPick={text => send(text)} />
              <ThreadAsks botId={room} shown={shown} />
              <PermissionCard lane={botChannel(room)} />
            </DecisionMotion>
          </BotMessages>
        </div>
        {away && <button type="button" className="room-jump" data-testid="room-jump" aria-label={t('room.toBottom')} title={t('room.toBottom')} onClick={toFoot}><ArrowDown size={16} aria-hidden /></button>}
        <BotComposer botId={room} initialDraft={draft} busy={speaking} placeholder={t('bots.placeholder')} notice={<><ReplyNotice room={room} messages={messages} bots={bots} self={self} lang={lang} /><MentionAway room={room} roster={roster} group={isGroupRoom(room)} /><ChatNotice /></>} roster={roster} onMentionOpen={poke} dropZone={zone} onSend={send} onStop={stop} />
      </div>
      <ChatFiles.Provider value={linkedFiles(messages)}><WorkPanel panel={panel} busy={busy} lang={lang} seats={screens} onSeat={seat} /></ChatFiles.Provider>
      <WebPane key={lane} channel={lane} busy={busy} docked={panel.shown && !compact} onStop={stop} toolbar={<SeatTabs seats={screens} lane={lane} lang={lang} onSeat={seat} />} />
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
          <BotMessages scope={opened === room ? room : undefined} messages={messages} self={row && { id: row.room, name: row.name, ...row.avatar ? { avatar: row.avatar } : {} }} {...work} after={status} foot={foot}>
            <DecisionMotion><TaskApprovals botId={room} /></DecisionMotion>
          </BotMessages>
        </div>
        <BotComposer botId={room} initialDraft="" busy={false} placeholder={t('room.friendPlaceholder', { name: row?.name ?? '' })} notice={row?.connected === false && <p className="chat-notice" role="status" data-testid="friend-away"><span>{t('room.friendAway')}</span></p>} dropZone={zone} onSend={send} onStop={() => undefined} />
      </div>
    </section>
  </>
}

export function RoomView({ room, rows, onOpen }: { room: string; rows: ListRows | null; onOpen?: (room: string) => void }) {
  const row = rows?.people.flatMap(section => section.rows).find(one => one.room === room)
  return <div className="room-window bots-view" data-testid="room-view" data-kind={isRoom(room) ? 'friend' : isGroupRoom(room) ? 'group' : 'bot'}>
    {isRoom(room) ? <FriendRoom room={room} row={row} /> : <BotRoom room={room} row={row} rows={rows} onOpen={onOpen} />}
  </div>
}
