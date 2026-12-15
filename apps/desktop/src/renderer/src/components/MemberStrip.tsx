import type { ListRows } from 'core'
import type { BotDto } from '../../../shared/types.js'
import { t } from '../i18n.js'
import { Avatar, avatarFace } from './Avatar.js'
import { Presence } from './Presence.js'
import { presenceOf } from '../lib/presence.js'

export function MemberStrip({ seats, bots, rows, onOpen }: { seats: readonly string[]; bots: readonly BotDto[]; rows: ListRows | null; onOpen?: ((room: string) => void) | undefined }) {
  const mine = rows?.people[0]?.rows ?? []
  return <span className="member-strip" data-testid="member-strip">{seats.map(id => {
    const bot = bots.find(one => one.id === id), state = mine.find(one => one.room === id), name = bot?.name ?? state?.name ?? ''
    return <button key={id} type="button" className="member-face" data-testid={`member-${id}`} aria-label={t('group.openMember', { name })} title={name} onClick={() => onOpen?.(id)}>
      <Avatar name={name} seed={id} {...avatarFace(bot?.avatar)} size={20} />
      <Presence of={presenceOf(state ?? {})} />
    </button>
  })}</span>
}
