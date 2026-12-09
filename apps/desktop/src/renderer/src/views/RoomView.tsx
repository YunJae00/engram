import { ArrowDown } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ListRow } from 'core'
import { isRoom, stateTurn, type RoomState } from '../../../shared/rooms.js'
import type { BotDto, ChatAttachmentDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { t } from '../i18n.js'
import { sendBotMessage } from '../lib/attachments.js'
import { isSaidLine, isYouLine, pendingStatus, stepLabel } from '../lib/pendingStatus.js'
import { stoppedText, threadLang, threadT } from '../lib/threadLang.js'
import { useStickToBottom } from '../lib/useStickToBottom.js'
import { useLoadEarlier } from '../lib/useLoadEarlier.js'
import { botChannel } from '../lib/botThreads.js'
import { botThreads, loadBotThread } from '../lib/botThreadsLive.js'
import { BotMessages, type Speaker } from '../components/BotMessages.js'
import { Choices, openChoices } from '../components/Choices.js'
import { WorkChip, WorkPanel, useWorkPanel } from '../components/WorkPanel.js'
import { usePreviewFrames } from '../components/usePreviewFrames.js'
import { useCompactBrowser } from '../lib/useCompactBrowser.js'
import { WebPane } from '../components/WebPane.js'
import { ThreadAsks } from '../components/ThreadAsks.js'
import { PermissionCard } from '../components/PermissionCard.js'
import { BotComposer } from '../components/BotComposer.js'
import { BotEmpty } from '../components/BotEmpty.js'
import { TaskApprovals } from '../components/TaskApprovals.js'
import { Avatar, avatarImage } from '../components/Avatar.js'
import { useListRows } from '../list/ListWindow.js'

function RoomHead({ row, children }: { row: ListRow | undefined; children?: ReactNode }) {
  useEffect(() => { if (row) document.title = row.name }, [row])
  return <header className="room-head" data-testid="room-head">
    <span className="room-chip">
      {row && <Avatar name={row.name} seed={row.room} image={avatarImage(row.avatar)} size={20} />}
      <strong>{row?.name ?? ''}</strong>
    </span>
    {row?.kind === 'friend' && <small data-testid="room-status">{t('list.friendBots', { owner: row.owner ?? '' })} · {t(row.connected ? 'list.online' : 'list.offline')}</small>}
    {children}
  </header>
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

function BotRoom({ room, row }: { room: string; row: ListRow | undefined }) {
  const bots = useBots()
  const bot = bots.find(one => one.id === room)
  const listRef = useRef<HTMLDivElement | null>(null)
  const thread = () => botThreads.thread(room)
  const { messages, loaded, busy, workLines, keptWork, draft, older } = useSyncExternalStore(botThreads.subscribe, thread, thread)
  const choices = openChoices(messages, busy)
  const frames = usePreviewFrames(botChannel(room))
  const { compact } = useCompactBrowser()
  const panel = useWorkPanel(botChannel(room), frames, busy, compact)
  const lang = threadLang(messages)
  useEffect(() => { void loadBotThread(room).catch(() => undefined) }, [room])
  const { away, toFoot } = useStickToBottom(listRef, messages.slice(older), room)
  useLoadEarlier(listRef, room, older)
  const send = (message: string, attachments: ChatAttachmentDto[] = []) => {
    if (message || attachments.length) void sendBotMessage(api, botThreads, room, message, attachments)
  }
  const stop = () => {
    const tt = threadT(lang), latest = workLines.at(-1)
    const said = botThreads.stop(room, stoppedText(messages, !latest ? undefined : isSaidLine(latest) || isYouLine(latest) ? pendingStatus(tt) : stepLabel(tt, latest)), tt('bubble.stopped'))
    void api.chatAbort(botChannel(room), said).catch(() => undefined)
  }
  const self: Speaker | undefined = bot ? { id: bot.id, name: bot.name, ...bot.avatar ? { avatar: bot.avatar } : {} } : row && { id: row.room, name: row.name, ...row.avatar ? { avatar: row.avatar } : {} }
  return <>
    <RoomHead row={row}><WorkChip panel={panel} lang={lang} /></RoomHead>
    <section className="room-body bots-main">
      <div className="bots-chat">
        <div className="bots-thread conversation-thread" data-testid="bots-thread" data-room={room} ref={listRef}>
          {messages.length === 0 && loaded && !busy && bot && <BotEmpty bot={bot} />}
          <BotMessages firstKey={-older} messages={messages} bots={bots} self={self} busy={busy} workLines={workLines} keptWork={keptWork}>
            <Choices options={choices} onPick={text => send(text)} />
            <ThreadAsks botId={room} questionShown={!busy && messages.at(-1)?.role === 'assistant' && !messages.at(-1)?.streaming ? messages.at(-1)?.text : undefined} failureShown={!!messages.at(-1)?.error} />
            <PermissionCard lane={botChannel(room)} />
          </BotMessages>
        </div>
        {away && <button type="button" className="room-jump" data-testid="room-jump" aria-label={t('room.toBottom')} title={t('room.toBottom')} onClick={toFoot}><ArrowDown size={16} aria-hidden /></button>}
        <BotComposer botId={room} initialDraft={draft} busy={busy} placeholder={t('bots.placeholder')} onSend={send} onStop={stop} />
      </div>
      <WorkPanel panel={panel} busy={busy} lang={lang} />
      <WebPane key={botChannel(room)} channel={botChannel(room)} busy={busy} onStop={stop} />
    </section>
  </>
}

function FriendRoom({ room, row }: { room: string; row: ListRow | undefined }) {
  const shown = () => botThreads.thread(room).messages
  const turns = useSyncExternalStore(botThreads.subscribe, shown, shown)
  const [local, setLocal] = useState<RoomState | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    let live = true
    const load = () => void api.roomTurns(room).then(next => { if (live) botThreads.load(room, next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'room:changed' && event.room === room) load() })
    return () => { live = false; off() }
  }, [room])
  const messages = turns.filter(turn => !stateTurn(turn))
  useStickToBottom(listRef, messages, room)
  const tt = threadT(threadLang(turns))
  const last = turns.at(-1), state = local ?? (last ? stateTurn(last) : undefined)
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
      <div className="bots-chat">
        <div className="bots-thread conversation-thread" data-testid="room-thread" data-room={room} ref={listRef}>
          <BotMessages messages={messages} self={row && { id: row.room, name: row.name, ...row.avatar ? { avatar: row.avatar } : {} }} busy={false} workLines={[]} keptWork={[]}>
            {state && <p className="bubble-caption room-state" role="status" data-testid="room-state">{tt(`room.${state}`)}</p>}
            <TaskApprovals botId={room} />
          </BotMessages>
        </div>
        <BotComposer botId={room} initialDraft="" busy={false} placeholder={t('room.friendPlaceholder', { name: row?.name ?? '' })} onSend={send} onStop={() => undefined} />
      </div>
    </section>
  </>
}

export function RoomView({ room }: { room: string }) {
  const rows = useListRows()
  const row = rows?.people.flatMap(section => section.rows).find(one => one.room === room)
  return <div className="room-window bots-view" data-testid="room-view" data-kind={isRoom(room) ? 'friend' : 'bot'}>
    {isRoom(room) ? <FriendRoom room={room} row={row} /> : <BotRoom room={room} row={row} />}
  </div>
}
