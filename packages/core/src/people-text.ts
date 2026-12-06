export type Reader = 'people' | 'app'
export const READER = { type: 'string', enum: ['people', 'app'] }
export const readerOf = (value: unknown): Reader | undefined => value === 'people' || value === 'app' ? value : undefined
export const LEFT_FOR_PERSON = 'left_for_person'

interface Held { surface: string; field?: string }
interface Typed { unsent: boolean; held: Held[] }
const lanes = new Map<string, Typed>()

export function typedFor(lane: string, surface: string, reader: Reader, field?: string): void {
  const typed = lanes.get(lane) ?? { unsent: false, held: [] }
  typed.unsent = true
  const replaced = (one: Held) => one.surface === surface && !!field && one.field === field
  typed.held = [...typed.held.filter(one => !replaced(one)), ...(reader === 'people' ? [{ surface, ...(field ? { field } : {}) }] : [])]
  lanes.set(lane, typed)
}

export const heldForPerson = (lane: string, surface: string): boolean => !!lanes.get(lane)?.held.some(one => one.surface === surface)

export const typedUnsent = (lane: string): boolean => lanes.get(lane)?.unsent === true

export function sent(lane: string): void {
  const typed = lanes.get(lane)
  if (typed) typed.unsent = false
}

export function jobEnded(lane: string): void {
  const typed = lanes.get(lane)
  if (typed) typed.held = []
}
