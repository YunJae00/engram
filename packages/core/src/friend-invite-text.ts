export const LINK_SCHEMES = ['openus', 'engram'], FRIEND_LINK = `${LINK_SCHEMES[0]}://friend/`
export const LINK_START = new RegExp(`^(?:${LINK_SCHEMES.join('|')})://friend/`)
export const isFriendLink = (text: string): boolean => LINK_START.test(text)
export const LINK_TEXT = new RegExp(`(?:${LINK_SCHEMES.join('|')})://friend/[\\w-]+(?:\\.[\\w-]+)?`, 'g')
