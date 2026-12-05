import { useSyncExternalStore } from 'react'
import type { BotDto } from '../../../shared/types.js'
import type { BotActivity } from '../lib/botActivity.js'
import { avatarState, BotAvatar, useAvatarTheme } from './BotAvatar.js'
import { BotActivityIndicator } from './BotActivityIndicator.js'
import { botThreads } from '../lib/botThreadsLive.js'
import { useTeam } from '../lib/teamLive.js'
import { lineLang } from '../lib/teamView.js'
import { SidebarTeam } from './TeamSummary.js'

export function SidebarPrimary({ bot, activity, active, onOpen }: { bot: BotDto; activity: BotActivity; active: boolean; onOpen(id: string): void }) {
  const theme = useAvatarTheme()
  const messages = useSyncExternalStore(botThreads.subscribe, () => botThreads.thread(bot.id).messages)
  const team = useTeam(bot.id)
  return <div className="sidebar-primary">
    <button className={`sidebar-primary-button${active ? ' active' : ''}`} data-testid={`bot-${bot.id}`} aria-current={active || undefined} title={bot.name} onClick={() => onOpen(bot.id)}>
      <span className="sidebar-conversation-avatar"><BotAvatar id={bot.id} override={bot.avatar} primary size={64} state={avatarState(activity)} theme={theme} /><BotActivityIndicator state={activity} /></span>
      <span className="sidebar-primary-name">{bot.name}</span>
    </button>
    <SidebarTeam team={team} lang={lineLang(messages, bot.lastMessage)} />
  </div>
}
