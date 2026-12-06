export type Reader = 'people' | 'app'
export const READER = { type: 'string', enum: ['people', 'app'] }
export const readerOf = (value: unknown): Reader | undefined => value === 'people' || value === 'app' ? value : undefined
export const LEFT_FOR_PERSON = 'left_for_person'

interface Typed { unsent: boolean; held?: { surface: string; text: string; field?: string } }
const lanes = new Map<string, Typed>()

export function typedFor(lane: string, surface: string, reader: Reader, text: string, field?: string): void {
  const typed = lanes.get(lane) ?? { unsent: false }
  typed.unsent = true
  if (reader === 'people') typed.held = { surface, text, ...(field ? { field } : {}) }
  else if (typed.held?.surface === surface && (!typed.held.field || !field || typed.held.field === field)) delete typed.held
  lanes.set(lane, typed)
}

export function heldForPerson(lane: string, surface: string): boolean {
  const typed = lanes.get(lane)
  if (typed?.held && typed.held.surface !== surface) delete typed.held
  return !!typed?.held
}

export function readBack(lane: string, surface: string, content: string): void {
  const typed = lanes.get(lane)
  if (typed?.held?.surface === surface && !content.includes(typed.held.text) && !content.includes(JSON.stringify(typed.held.text).slice(1, -1))) delete typed.held
}

export const typedUnsent = (lane: string): boolean => lanes.get(lane)?.unsent === true

export function sent(lane: string): void {
  const typed = lanes.get(lane)
  if (typed) typed.unsent = false
}

export function jobEnded(lane: string): void {
  delete lanes.get(lane)?.held
}
