export interface WireOffer { u: string; p: string; f: string; s: string; c: [string, number][] }

export type LinkRequest = { op: 'offer' } | { op: 'answer'; offer: WireOffer } | { op: 'finish'; handle: number; answer: WireOffer }

export type LinkCall =
  | (LinkRequest & { id: number })
  | { op: 'send'; handle: number; frame: string }
  | { op: 'close'; handle: number }

export type LinkPost =
  | { id: number; result?: { handle: number; local?: WireOffer }; error?: string }
  | { event: 'open'; handle: number; binding: string; remote: string }
  | { event: 'frame'; handle: number; frame: string }
  | { event: 'closed'; handle: number }

export interface FriendLinkBridge { listen(on: (call: LinkCall) => void): void; post(message: LinkPost): void }
