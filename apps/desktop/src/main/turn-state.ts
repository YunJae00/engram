export const answering = new Set<string>()
export const STEER_CAP = 4000
export const asides = new Map<string, { role: 'user' | 'assistant'; text: string }[]>()
export function takeAsides(channel: string): { role: 'user' | 'assistant'; text: string }[] {
  const said = asides.get(channel) ?? []
  asides.delete(channel)
  return said
}
export const turnGoals = new Map<string, string>()
const STEP_MS = 2000
interface PartStep { line: string; at: number; next: string; timer?: ReturnType<typeof setTimeout> }
const partSteps = new Map<string, PartStep>()
const STEP_KIND = /^([A-Za-z_]+): /
let stepChanged: () => void = () => undefined
export const onPartStep = (listener: () => void): void => { stepChanged = listener }
export const partLine = (key: string): string | undefined => partSteps.get(key)?.line
export const partStep = (key: string): string | undefined => STEP_KIND.exec(partLine(key) ?? '')?.[1]
const partTrails = new Map<string, string[]>()
export function takePartTrail(key: string): string[] {
  const kinds = partTrails.get(key) ?? []
  partTrails.delete(key)
  return kinds
}
export function notePartStep(key: string, line: string): void {
  const kind = STEP_KIND.exec(line)?.[1]
  if (!kind) return
  partTrails.set(key, [...partTrails.get(key) ?? [], kind])
  const now = partSteps.get(key)
  if (!now) { partSteps.set(key, { line, at: Date.now(), next: line }); stepChanged(); return }
  now.next = line
  if (now.timer) return
  const show = (): void => {
    delete now.timer
    if (partSteps.get(key) !== now || now.next === now.line) return
    now.line = now.next; now.at = Date.now(); stepChanged()
  }
  const wait = now.at + STEP_MS - Date.now()
  if (wait <= 0) show(); else now.timer = setTimeout(show, wait)
}
export function endPartStep(key: string): void {
  clearTimeout(partSteps.get(key)?.timer)
  partSteps.delete(key)
}
export const turnIds = new Map<string, string>()
export const workSoFar = new Map<string, string[]>()
