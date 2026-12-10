import { FRIEND_PORTS, type WireOffer } from '../shared/friend-link.js'

const ROLES = ['actpass', 'active', 'passive'], WIRE_ADDRESSES = 3

const v6Bytes = (address: string): number[] | undefined => {
  const [head = '', tail, ...more] = address.split('::')
  const groups = (text: string) => text ? text.split(':') : []
  const all = tail === undefined ? groups(head) : [...groups(head), ...Array<string>(Math.max(0, 8 - groups(head).length - groups(tail).length)).fill('0'), ...groups(tail)]
  if (more.length || all.length !== 8 || !all.every(one => /^[\da-f]{1,4}$/i.test(one))) return undefined
  return all.flatMap(one => [parseInt(one, 16) >> 8, parseInt(one, 16) & 255])
}

const addressBytes = (address: string): number[] | undefined => {
  const four = address.split('.')
  if (four.length === 4) return four.every(one => /^\d{1,3}$/.test(one) && Number(one) < 256) ? [4, ...four.map(Number)] : undefined
  const six = v6Bytes(address)
  return six && [6, ...six]
}

export function packWire(offer: WireOffer): string {
  const text = (one: string) => [one.length, ...Buffer.from(one, 'latin1')]
  const addresses = offer.c.flatMap(([address, port]) => {
    const bytes = addressBytes(address)
    return bytes && port >= FRIEND_PORTS.min && port <= FRIEND_PORTS.max ? [[...bytes, port - FRIEND_PORTS.min]] : []
  }).slice(0, WIRE_ADDRESSES)
  return Buffer.from([...Buffer.from(offer.f, 'base64'), Math.max(0, ROLES.indexOf(offer.s)), ...text(offer.u), ...text(offer.p), ...addresses.flat()]).toString('base64url')
}

export function unpackWire(wire: string): WireOffer | undefined {
  const bytes = Buffer.from(wire, 'base64url')
  let at = 33
  const text = () => { const size = bytes[at] ?? 0, one = bytes.subarray(at + 1, at + 1 + size).toString('latin1'); at += 1 + size; return one }
  const u = text(), p = text(), c: [string, number][] = []
  while (at < bytes.length) {
    const family = bytes[at], size = family === 4 ? 4 : family === 6 ? 16 : 0, raw = [...bytes.subarray(at + 1, at + 1 + size)]
    if (!size || raw.length < size || at + 1 + size >= bytes.length) return undefined
    const address = family === 4 ? raw.join('.') : Array.from({ length: 8 }, (_, n) => ((raw[2 * n]! << 8) | raw[2 * n + 1]!).toString(16)).join(':')
    c.push([address, FRIEND_PORTS.min + bytes[at + 1 + size]!])
    at += 2 + size
  }
  return bytes.length >= 33 && ROLES[bytes[32]!] && u && p ? { f: bytes.subarray(0, 32).toString('base64'), s: ROLES[bytes[32]!]!, u, p, c } : undefined
}
