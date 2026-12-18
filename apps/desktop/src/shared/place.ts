const PREFIX = 'bot-'

export interface Place { channel: string; lane: string; room: string; botId: string }

export const place = (room: string, botId: string): Place => {
  const lane = room === botId ? botId : `${room}@${botId}`
  return { channel: `${PREFIX}${lane}`, lane, room, botId }
}

export const botChannel = (botId: string): string => place(botId, botId).channel

export const placeOf = (channel: string): Place | undefined => {
  if (!channel.startsWith(PREFIX)) return undefined
  const lane = channel.slice(PREFIX.length).split('~')[0]!, at = lane.indexOf('@')
  return at < 0 ? place(lane, lane) : place(lane.slice(0, at), lane.slice(at + 1))
}

export const roomOfChannel = (channel: string): string | undefined => placeOf(channel)?.room
export const botOfPlace = (channel: string): string | undefined => placeOf(channel)?.botId
export const workChannel = (work: { room?: string | undefined; botId: string }): string => place(work.room ?? work.botId, work.botId).channel

const SIGN_IN_CARD = 'engram://sign-in/'
export const signInCard = (channel: string): string => `${SIGN_IN_CARD}${encodeURIComponent(channel)}`
export const signInChannel = (url: string): string | undefined => url.startsWith(SIGN_IN_CARD) ? decodeURIComponent(url.slice(SIGN_IN_CARD.length)) : undefined
