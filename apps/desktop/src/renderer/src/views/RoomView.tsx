import { useEffect, useState, useSyncExternalStore } from 'react'
import { stateTurn, type RoomState } from '../../../shared/rooms.js'
import type { ChatAttachmentDto } from '../../../shared/types.js'
import { api } from '../api.js'
import { threadLang, threadT } from '../lib/threadLang.js'
import { botThreads } from '../lib/botThreadsLive.js'
import { BotComposer } from '../components/BotComposer.js'
import { BotMessages } from '../components/BotMessages.js'
import { TaskApprovals } from '../components/TaskApprovals.js'

export function RoomView({ room }: { room: string }) {
  const shown = () => botThreads.thread(room).messages
  const turns = useSyncExternalStore(botThreads.subscribe, shown, shown)
  const [local, setLocal] = useState<RoomState | null>(null)
  useEffect(() => {
    let live = true
    const load = () => void api.roomTurns(room).then(next => { if (live) botThreads.load(room, next) }).catch(() => undefined)
    load()
    const off = api.onEvent(event => { if (event.type === 'room:changed' && event.room === room) load() })
    return () => { live = false; off() }
  }, [room])
  const messages = turns.filter(turn => !stateTurn(turn))
  const t = threadT(threadLang(turns))
  const last = turns.at(-1), state = local ?? (last ? stateTurn(last) : undefined)
  const send = (text: string, attachments: readonly ChatAttachmentDto[]) => {
    if (!text && !attachments.length) return
    setLocal(null)
    botThreads.setDraft(room, '')
    botThreads.setAttachments(room, [])
    void api.roomSend(room, text, attachments.map(one => one.id))
  }
  return (
    <div className="bots-view room-view" data-testid="room-view">
      <section className="bots-main">
        <div className="bots-chat">
          <div className="bots-thread conversation-thread" data-testid="room-thread">
            <BotMessages messages={messages} busy={false} status="" workLines={[]} keptWork={[]}>
              {state && <p className="chat-status-line room-state" role="status" data-testid="room-state">{t(`room.${state}`)}</p>}
              <TaskApprovals botId={room} />
            </BotMessages>
          </div>
          <BotComposer botId={room} initialDraft="" busy={false} onSend={send} onStop={() => undefined} />
        </div>
      </section>
    </div>
  )
}
