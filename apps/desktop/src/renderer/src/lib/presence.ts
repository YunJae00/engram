export type Presence = 'waiting' | 'working' | 'queued' | 'idle'

export const presenceOf = (bot: { waiting?: boolean | undefined; working?: boolean | undefined; queued?: number | undefined }): Presence =>
  bot.waiting ? 'waiting' : bot.working ? 'working' : bot.queued ? 'queued' : 'idle'

export const presenceKey = (presence: Presence): 'presence.waiting' | 'presence.working' | 'presence.queued' | undefined =>
  presence === 'idle' ? undefined : `presence.${presence}`
