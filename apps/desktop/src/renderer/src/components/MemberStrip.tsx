import type { ListRows } from 'core'
import type { BotDto } from '../../../shared/types.js'
import { t } from '../i18n.js'
import { Avatar, avatarFace } from './Avatar.js'
import { botState } from '../../../shared/bot-state.js'
import { rowLabel } from '../list/rowLine.js'

export function MemberStrip({ room, seats, bots, rows, onOpen }: { room: string; seats: readonly string[]; bots: readonly BotDto[]; rows: ListRows | null; onOpen?: ((room: string) => void) | undefined }) {
  const mine = rows?.people[0]?.rows ?? [], live = rows?.people.flatMap(section => section.rows).find(one => one.room === room)?.live ?? []
  return <span className="member-strip" data-testid="member-strip">{seats.map(id => {
    const bot = bots.find(one => one.id === id), own = mine.find(one => one.room === id), row = own && live.includes(id) ? { ...own, working: true } : own, name = bot?.name ?? row?.name ?? ''
    return <button key={id} type="button" className="member-face" data-testid={`member-${id}`} aria-label={t('group.openMember', { name })} title={row ? rowLabel(row) : name} onClick={() => onOpen?.(id)}>
      <Avatar name={name} seed={id} {...avatarFace(bot?.avatar)} size={20} state={botState(row ?? {})} />
    </button>
  })}</span>
}
