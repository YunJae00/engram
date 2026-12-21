export const answering = new Set<string>()
export const STEER_CAP = 4000
export const asides = new Map<string, { role: 'user' | 'assistant'; text: string }[]>()
export function takeAsides(channel: string): { role: 'user' | 'assistant'; text: string }[] {
  const said = asides.get(channel) ?? []
  asides.delete(channel)
  return said
}
export const turnGoals = new Map<string, string>()
export const partSteps = new Map<string, string>()
export const turnIds = new Map<string, string>()
export const workSoFar = new Map<string, string[]>()
