export interface DeskObservedControl {
  id: string
  type: string
  name: string
  value?: string | null
  can: { set: boolean; press: boolean }
  enabled: boolean
  offscreen: boolean
  focused: boolean
  secret: boolean
}

export interface DeskObservation {
  title: string
  identity?: string
  snapshot: string
  sparseTree?: boolean
  controls: DeskObservedControl[]
}

export interface DeskControl { id: string; role: string; name: string; value?: string; can: 's' | 'p' | 'sp'; focused: boolean }

export interface DeskView {
  snapshot: string
  app: string
  window: string
  open: string[]
  controls: DeskControl[]
  more: number
  bare: boolean
}

export interface DeskTarget { id?: string | null; name?: string | null; role?: string | null }
export type Resolved = { control: DeskControl } | { miss: 'none' | 'ambiguous'; count: number }

const CONTROLS = 40
const OPEN = 12
const NAME = 60
const VALUE = 40
export const VIEW_CHARS = 1400

const cut = (text: string, max: number): string => text.length > max ? `${text.slice(0, max - 1)}…` : text
const line = (control: DeskControl): string =>
  `${control.id} ${control.role} ${JSON.stringify(control.name)} [${control.can}]${control.value === undefined ? '' : ` =${JSON.stringify(control.value)}`}${control.focused ? ' [focused]' : ''}`
const head = (view: Pick<DeskView, 'app' | 'window' | 'open'>): string[] =>
  [`app ${JSON.stringify(view.app)} window ${JSON.stringify(view.window)}`, ...view.open.length ? [`open ${view.open.map(name => JSON.stringify(name)).join(' ')}`] : []]

export function compactView(observation: DeskObservation, app: string, open: readonly string[]): DeskView {
  const usable = observation.controls.filter(control => control.enabled && !control.offscreen && (control.can.set || control.can.press))
  const ordered = [...usable.filter(control => control.focused), ...usable.filter(control => !control.focused)]
  const window = cut(observation.title, NAME)
  const others = open.filter(name => name !== app).slice(0, OPEN).map(name => cut(name, NAME))
  let used = head({ app, window, open: others }).join('\n').length
  const controls: DeskControl[] = []
  for (const control of ordered) {
    if (controls.length === CONTROLS) break
    const value = control.can.set && !control.secret && control.value ? cut(control.value, VALUE) : undefined
    const shown: DeskControl = { id: control.id, role: control.type, name: cut(control.name, NAME), can: control.can.set && control.can.press ? 'sp' : control.can.set ? 's' : 'p', focused: control.focused, ...value === undefined ? {} : { value } }
    const size = line(shown).length + 1
    if (used + size > VIEW_CHARS) break
    used += size
    controls.push(shown)
  }
  return { snapshot: observation.snapshot, app, window, open: others, controls, more: usable.length - controls.length, bare: observation.sparseTree === true || usable.length === 0 }
}

export function viewText(view: DeskView): string {
  return [...head(view), ...view.controls.map(line), ...view.more ? [`more ${view.more}`] : [], ...view.bare ? ['bare'] : []].join('\n')
}

export function resolveTarget(view: DeskView, target: DeskTarget): Resolved {
  const found = target.id
    ? view.controls.filter(control => control.id === target.id)
    : view.controls.filter(control => control.name === target.name && control.role.toLowerCase() === target.role?.toLowerCase())
  return found.length === 1 ? { control: found[0]! } : { miss: found.length ? 'ambiguous' : 'none', count: found.length }
}
