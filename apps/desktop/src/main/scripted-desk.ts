import type { DeskPort } from './desktop-agent.js'
import { desktopFailure } from './desktop-failure.js'
import type { OfficePort } from './office-live.js'
import type { QuietControlDto, QuietObservationDto } from '../shared/desktop.js'

export interface ScriptedControl { name: string; type: string; value?: string; set?: boolean; press?: boolean }
export interface ScriptedApp { name: string; controls: ScriptedControl[]; slowMs?: number; front?: boolean }
export interface ScriptedAction { do: 'open' | 'set' | 'press'; app: string; control?: string; text?: string }
export interface ScriptedOffice { excel?: { workbook: string; sheet: string; cells: (string | number)[][] }; outlook?: { mail: { from: string; subject: string; text: string }[] } }
export interface DeskRecord { values: Record<string, string>; presses: string[] }

const NOT_HERE = 'not available here'
const notHere = (): never => { throw new Error(NOT_HERE) }

export function scriptedDesk(apps: ScriptedApp[] = [], acted: (action: ScriptedAction) => void = () => undefined): { desk: DeskPort; record(): Record<string, DeskRecord> } {
  const state = apps.map(app => ({ name: app.name, front: app.front === true, slowMs: app.slowMs ?? 0, controls: app.controls.map((control, at) => ({ ...control, id: `c${at + 1}`, value: control.value ?? '' })), presses: [] as string[] }))
  const issued = new Map<string, QuietObservationDto>()
  const scanned = new Set<string>()
  const find = (name: string) => state.find(app => app.name.toLowerCase() === name.trim().toLowerCase()) ?? (() => { throw new Error(`No open window matches "${name}". Open windows: ${state.map(app => app.name).join(', ') || 'none'}.`) })()
  const observe = (name: string, wanted?: string): QuietObservationDto => {
    const app = find(name), index = state.indexOf(app)
    scanned.add(app.name)
    const controls: QuietControlDto[] = app.controls.map(control => ({ id: control.id, name: control.name, type: control.type, value: control.set ? control.value : null, can: { set: !!control.set, press: !!control.press, text: true }, enabled: true, offscreen: false, focused: false, secret: false }))
    const view: QuietObservationDto = { ...(wanted ? { find: wanted } : {}), searchComplete: true, window: `w${index + 1}`, pid: index + 1, title: app.name, snapshot: String(issued.size + 1).padStart(32, '0'), controls, texts: [], skippedControls: 0, skippedTexts: 0, ms: 0, state: { foreground: false, idleMs: 60_000, minimized: false } }
    issued.set(view.snapshot, view)
    return view
  }
  const slow = (name: string, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = setTimeout(resolve, find(name).slowMs)
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('cancelled')) }, { once: true })
  })
  const control = (name: string, id: string) => find(name).controls.find(one => one.id === id) ?? (() => { throw new Error('This snapshot is stale.') })()
  const desk: DeskPort = {
    available: () => true,
    listApps: async () => state.map(app => ({ id: app.name, name: app.name })),
    volume: async () => notHere(),
    permissionState: async () => NOT_HERE,
    showWorkPreview: () => {},
    permissionFailure: async (error, _lane, options) => desktopFailure(error, options),
    retryOnPermission: async (_lane, error) => { throw error },
    permissionDenied: () => false,
    desktopImage: async () => notHere(),
    bindDesktopForLane: async () => notHere(),
    desktopBinding: () => undefined,
    desktopWindows: async () => state.map((app, at) => ({ id: `w${at + 1}`, name: app.name, ...(app.front ? { foreground: true } : {}) })),
    officeStartRefused: async () => '',
    accessLiveDocument: async () => notHere(),
    desktopObservation: () => notHere(),
    setDesktopHandoverReset: () => {},
    assertDesktopTurnNotStopped: () => {},
    actOnDesktop: async () => notHere(),
    desktopControlStatus: () => notHere(),
    startDesktopControl: async () => notHere(),
    openDesktopApp: async (_lane, name) => { acted({ do: 'open', app: find(name).name }); return JSON.stringify({ alreadyOpen: true, opened: false, title: find(name).name, hint: 'The app was already open. Read it with app_read.' }) },
    readControlledDesktop: async () => notHere(),
    withDesktopActivity: (_lane, run) => run(),
    desktopSequence: async () => notHere(),
    quietControlName: (snapshot, id) => issued.get(snapshot)?.controls.find(one => one.id === id)?.name,
    quietSnapshot: snapshot => issued.get(snapshot),
    quietVerdict: (_lane, name) => { const app = name ? state.find(one => one.name.toLowerCase() === name.toLowerCase()) : undefined; return app && scanned.has(app.name) ? { verdict: 'covered', title: app.name } : { verdict: 'unknown' } },
    quietScan: async (_lane, name, wanted) => observe(name, wanted),
    quietSet: async (_lane, name, _snapshot, id, text, _expected, signal) => { const one = control(name, id); if (!one.set) throw new Error('This control cannot be set.'); await slow(name, signal); one.value = text; acted({ do: 'set', app: find(name).name, control: one.name, text }); return { landed: true, exact: true, value: text, ms: 0, control: id, how: 'ax', foregroundChanged: false } },
    quietPress: async (_lane, name, _snapshot, id, signal) => { const app = find(name), one = control(name, id); if (!one.press) throw new Error('This control cannot be pressed.'); await slow(name, signal); app.presses.push(one.name); acted({ do: 'press', app: app.name, control: one.name }); return { landed: true, pressed: one.name, control: id, how: 'ax', foregroundChanged: false } },
    quietText: async (_lane, name) => { const text = find(name).controls.map(one => [one.name, one.value].filter(Boolean).join(': ')).join('\n'); return { text, chars: text.length, headClipped: false, settled: true, waitedMs: 0 } },
  }
  return { desk, record: () => Object.fromEntries(state.map(app => [app.name, { values: Object.fromEntries(app.controls.map(one => [one.name, one.value])), presses: app.presses }])) }
}

const cellAt = (ref: string): [number, number] => {
  const [, letters, digits] = /^([A-Za-z]+)(\d+)$/.exec(ref)!
  return [Number(digits) - 1, [...letters!.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1]
}

export function scriptedOffice(office?: ScriptedOffice): OfficePort {
  return {
    apps: () => office ? { excel: !!office.excel, word: false, powerpoint: false, outlook: !!office.outlook } : null,
    run: async (_lane, op, args) => {
      const book = office?.excel
      if (op === 'excel.workbooks' && book) return [{ name: book.workbook, active: true, sheets: [book.sheet] }]
      if (op === 'excel.read' && book) {
        if (args['workbook'] !== book.workbook || args['sheet'] !== book.sheet) throw new Error(`Open workbooks: ${book.workbook} (sheet ${book.sheet}).`)
        const [from, to = from] = String(args['range']).split(':').map(cellAt)
        const rows = book.cells.slice(Math.min(from![0], to![0]), Math.max(from![0], to![0]) + 1).map(row => row.slice(Math.min(from![1], to![1]), Math.max(from![1], to![1]) + 1))
        return { workbook: book.workbook, sheet: book.sheet, range: args['range'], values: rows }
      }
      if (op === 'outlook.mail' && office?.outlook) return office.outlook.mail
      return notHere()
    },
  }
}
