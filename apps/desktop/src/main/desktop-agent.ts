import type { DesktopActionContext } from './desktop-opt-in.js'
import type { showWorkPreview } from './work-preview.js'
import type { DesktopNodeDto, DesktopObservationDto, QuietObservationDto } from '../shared/desktop.js'
import { clickSettled, observationKey, quietKey, scrollPages, settle, STILL_CHANGING } from './desktop-settle.js'
import { desktopTools, heldForPerson, LEFT_FOR_PERSON, liveDocumentTools, quietDesktopTools, sent, typedFor, typedUnsent, type AgentTool, type DesktopAction, type ToolOutcome } from 'core'
import type { permissionFailure } from './desktop-permission.js'
import type { retryOnPermission } from './desktop-permission-retry.js'
import { desktopFailure } from './desktop-failure.js'
import type { desktopImage } from './desktop-image.js'
import type { bindDesktopForLane, desktopBinding, desktopWindows } from './desktop-access.js'
import type { officeStartRefused } from './office-mac.js'
import type { accessLiveDocument, desktopObservation, setDesktopHandoverReset, assertDesktopTurnNotStopped, actOnDesktop, desktopControlStatus, startDesktopControl, openDesktopApp, readControlledDesktop, withDesktopActivity } from './desktop-control.js'
import type { desktopSequence } from './desktop-sequence.js'
import type { quietControlName, quietSnapshot, quietPress, quietScan, quietSet, quietText, quietVerdict } from './desktop-quiet.js'
import { formatPress, formatScan, formatSet, formatText } from './desktop-quiet-format.js'
import { prepareQuietConfirmation, pressQuietConfirmed, confirmationFailure } from './desktop-quiet-confirm.js'
import { flog } from './flog.js'
import type { permissionDenied } from './desktop-permission-state.js'
import { outcomeChain } from './desktop-outcome.js'
import type { systemVolumeTool } from './desktop-volume.js'
import { sendsKey, typeArgs, typedReport, typedUnverified, withTypeReceipt, type TypeReceipt } from './desktop-text-insert.js'

export interface DeskPort {
  available(): boolean
  listApps(): Promise<unknown>
  volume: NonNullable<Parameters<typeof systemVolumeTool>[0]>
  permissionState: AgentTool['run']
  showWorkPreview: typeof showWorkPreview
  permissionFailure: typeof permissionFailure
  retryOnPermission: typeof retryOnPermission
  permissionDenied: typeof permissionDenied
  desktopImage: typeof desktopImage
  bindDesktopForLane: typeof bindDesktopForLane
  desktopBinding: typeof desktopBinding
  desktopWindows: typeof desktopWindows
  officeStartRefused: typeof officeStartRefused
  accessLiveDocument: typeof accessLiveDocument
  desktopObservation: typeof desktopObservation
  setDesktopHandoverReset: typeof setDesktopHandoverReset
  assertDesktopTurnNotStopped: typeof assertDesktopTurnNotStopped
  actOnDesktop: typeof actOnDesktop
  desktopControlStatus: typeof desktopControlStatus
  startDesktopControl: typeof startDesktopControl
  openDesktopApp: typeof openDesktopApp
  readControlledDesktop: typeof readControlledDesktop
  withDesktopActivity: typeof withDesktopActivity
  desktopSequence: typeof desktopSequence
  quietControlName: typeof quietControlName
  quietSnapshot: typeof quietSnapshot
  quietPress: typeof quietPress
  quietScan: typeof quietScan
  quietSet: typeof quietSet
  quietText: typeof quietText
  quietVerdict: typeof quietVerdict
}

const IRREVERSIBLE = /\b(send|submit|post|publish|delete|remove|trash|bin|recycle|erase|discard|pay|purchase|buy|save|apply|confirm order|sign out|log out)\b|보내기|전송|제출|게시|삭제|제거|휴지통|지우기|비우기|버리기|결제|구매|저장|적용|주문|로그아웃/i
export const irreversibleName = (name: string): boolean => IRREVERSIBLE.test(name)

export function shownDraft(fields: { value?: string | null | undefined; secret: boolean }[] | undefined, typed?: string): string | undefined {
  if (!fields || fields.some(field => field.secret)) return undefined
  return typed?.trim() || fields.find(field => !!field.value)?.value || undefined
}

const mayRetryClick = (node: DesktopNodeDto) => !irreversibleName(node.name) && !/CheckBox|RadioButton|Switch|Toggle/i.test(node.controlType)

async function noAppYet(desk: DeskPort): Promise<Error> {
  const open = (await desk.desktopWindows()).map(one => one.name).join(', ')
  return new Error(`No app is connected to this chat yet. Name the app to observe. Open windows: ${open || 'none'}.`)
}

async function lookDesktop(desk: DeskPort, lane: string, signal?: AbortSignal, app?: string): Promise<ToolOutcome> {
  signal?.throwIfAborted()
  desk.assertDesktopTurnNotStopped(lane)
  if (!app && !desk.desktopBinding(lane)) throw await noAppYet(desk)
  const binding = await desk.bindDesktopForLane(lane, app ? { app } : {})
  desk.showWorkPreview(binding)
  return desk.desktopImage(binding, () => desk.readControlledDesktop(lane, signal), signal)
}

async function listWindows(desk: DeskPort, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const windows = await desk.desktopWindows()
  signal?.throwIfAborted()
  if (windows.length === 0) return 'No app windows are open.'
  return windows.map((one) => `- ${one.id} ${one.name}${one.foreground ? ' (in front)' : ''}`).join('\n')
}

async function readAgain(desk: DeskPort, lane: string, app: string, receipt: string, observed?: () => void, signal?: AbortSignal, before?: QuietObservationDto, field?: { runtimeId?: string; name: string; type: string }): Promise<string> {
  const result = JSON.parse(receipt) as Record<string, unknown>
  try {
    const { view: reading, settled } = await settle(() => desk.quietScan(lane, app, undefined, signal), quietKey, signal ? { signal } : {})
    const appNow = formatScan(reading, undefined)
    const unchangedContainer = settled && before && quietKey(before) === quietKey(reading)
    const nearby = Array.isArray(result.nearby) ? result.nearby.map((button: { id: string; runtimeId?: string; name: string }) => {
      const matches = reading.controls.filter(control => button.runtimeId ? control.runtimeId === button.runtimeId : control.name === button.name)
      return { ...button, snapshot: matches.length === 1 ? reading.snapshot : result.snapshot, id: matches.length === 1 ? matches[0]!.id : button.id }
    }) : undefined
    const now = field && reading.controls.filter(control => field.runtimeId ? control.runtimeId === field.runtimeId : control.name === field.name && control.type === field.type)
    const valueNow = now?.length === 1 ? now[0]!.value ?? '' : undefined
    observed?.()
    return JSON.stringify({ ...result, ...(nearby ? { nearby } : {}), appNow, ...(field ? { valueNow: valueNow ?? null, setField: { name: field.name, type: field.type } } : {}), ...(settled ? {} : { stillChanging: STILL_CHANGING }), ...(unchangedContainer ? desktopFailure('No observed effect', { delivered: true, container: true }) : {}) })
  } catch (error) {
    signal?.throwIfAborted()
    return JSON.stringify({ ...result, observationMayBeStale: true, ...await desk.permissionFailure(error, lane, { delivered: true }) })
  }
}

const CATALOG_MS = 10 * 60_000
const catalogs = new WeakMap<DeskPort, { at: number; list: Promise<string> }>()
function appCatalog(desk: DeskPort): Promise<string> {
  let catalog = catalogs.get(desk)
  if (!catalog || Date.now() - catalog.at > CATALOG_MS) {
    const list = desk.listApps().then(apps => JSON.stringify(apps))
    catalogs.set(desk, catalog = { at: Date.now(), list })
    list.catch(() => { if (catalogs.get(desk)?.list === list) catalogs.delete(desk) })
  }
  return catalog.list
}

const leftForPerson = JSON.stringify({ [LEFT_FOR_PERSON]: true, pressed: false, delivery: 'not_delivered' })
export function desktopAgentTools(lane: string, desk: DeskPort): AgentTool[] {
  if (!desk.available()) return []
  const surface = (): string => desk.desktopBinding(lane)?.name ?? ''
  const typedHere = new Set<string>()
  const typedByRun = (value: string | null | undefined): string | undefined => value && typedHere.has(value) ? value : undefined
  const quiet = quietDesktopTools({
    scan: async (app, find, signal, options) => formatScan(await desk.quietScan(lane, app, find, signal, options), find),
    set: async (app, snapshot, control, text, expected, reader, context) => {
      const target = desk.quietSnapshot(snapshot)?.controls.find(item => item.id === control)
      const receipt = await desk.quietSet(lane, app, snapshot, control, text, expected, context.signal)
      const result = formatSet(receipt, text)
      if (receipt.landed) { typedFor(lane, app, reader, receipt.exact ? control : undefined); typedHere.add(receipt.value) }
      return readAgain(desk, lane, app, result, context.onObservedAfterAction, context.signal, undefined, target && { ...(target.runtimeId ? { runtimeId: target.runtimeId } : {}), name: target.name, type: target.type })
    },
    press: async (app, snapshot, control, context, options) => {
      const name = desk.quietControlName(snapshot, control)
      if (name === undefined) return JSON.stringify(desktopFailure('This snapshot is stale. Read the app again before acting.'))
      const previous = desk.quietSnapshot(snapshot)
      const container = /treeitem|row|group/i.test(previous?.controls.find(item => item.id === control)?.type ?? '')
      const field = previous?.controls.find(item => item.id === control)
      const activationKey = ['Enter', 'Control+Enter'].includes(options?.key ?? '')
      const sendsKey = activationKey && field?.can.set && !!field.value
      const draftButton = !options?.action && (!options?.key || activationKey) && /button/i.test(field?.type ?? '')
        && !!previous?.controls.some(item => item.can.set && !!item.value)
      const consequential = sendsKey || draftButton || (!options?.action && (!options?.key || activationKey) && (!name || irreversibleName(name)))
      if (consequential && heldForPerson(lane, app)) return leftForPerson
      let confirmedResult
      if (consequential) {
        if (!previous) return JSON.stringify(desktopFailure('This snapshot is stale.'))
        const approval = await prepareQuietConfirmation(desk, lane, app, previous, control, !!sendsKey || draftButton || /send|submit|post|publish|보내기|전송|제출|게시/i.test(name), context.signal)
        if (!approval) return JSON.stringify(confirmationFailure())
        if (!await (context as DesktopActionContext).approveAppAction?.(app, sendsKey ? 'Send' : name || 'Unnamed control', snapshot, approval.scope, { app: desk.desktopBinding(lane)?.name, sending: shownDraft(previous.controls.map(item => ({ value: sendsKey ? item === field ? item.value : undefined : typedByRun(item.value), secret: !!item.secret }))) }))
          return JSON.stringify({ error: 'policy_denied', delivery: 'not_delivered', retry: 'unsafe', hint: 'This consequential action was not approved. No input was sent. Do not try it another way (no foreground control, no other key, button or app): tell the person it was not done and end the turn, or keep to reading.' })
        try { confirmedResult = await pressQuietConfirmed(desk, lane, app, approval, context.signal, options) }
        catch (error) {
          if (/snapshot is stale/i.test(String(error))) return JSON.stringify(confirmationFailure())
          throw error
        }
      }
      const result = formatPress(confirmedResult ?? await desk.quietPress(lane, app, snapshot, control, context.signal, options))
      if (consequential) context.onCommitted?.()
      return readAgain(desk, lane, app, result, context.onObservedAfterAction, context.signal, container ? previous : undefined)
    },
    text: async (app, snapshot, control, settleSeconds, signal) => formatText(await desk.quietText(lane, app, snapshot, control, settleSeconds * 1000, signal)),
  })
  let handover: Promise<void> | undefined
  const chain = outcomeChain()
  let seen: DesktopObservationDto[] = []
  const remember = (view: DesktopObservationDto) => { seen = [...seen.slice(-1), view]; return view }
  desk.setDesktopHandoverReset(lane, () => { handover = undefined })
  const quietFirst = async (context: DesktopActionContext, app?: string): Promise<void> => {
    context.signal?.throwIfAborted()
    try { desk.assertDesktopTurnNotStopped(lane) }
    catch (error) { handover = undefined; throw error }
    const found = desk.quietVerdict(lane, app ?? desk.desktopBinding(lane)?.name)
    if (found.verdict === 'unknown') throw new Error('Read the app with app_read first. The hands tools, which take the mouse and keyboard, are only for an app whose controls app_read reports without any action.')
    if (found.truncated && !found.searched) throw new Error('The last quiet scan was truncated. Use app_read with find first, then root and snapshot if searchComplete is false, before requesting hands control.')
    const control = desk.desktopControlStatus()
    if (control.lane === lane && ['ready', 'running'].includes(control.state)) return
    if (control.lane === lane && control.state === 'paused') {
      handover = undefined
      throw new Error(`Computer control stopped: ${(control.reason ?? 'control is paused').replace(/[.]+$/, '')}. Ask the person before requesting it again.`)
    }
    handover ??= (async () => {
      const binding = desk.desktopBinding(lane)
      flog('harness', JSON.stringify({ kind: 'host', operation: 'hands-handover', lane, reason: found.verdict === 'bare' ? 'quiet-provider-unavailable' : 'quiet-action-needs-hands' }))
      if (!await context.approveComputerControl?.(lane)) throw new Error('Foreground control was declined by the person. No input was sent.')
      context.signal?.throwIfAborted()
      desk.assertDesktopTurnNotStopped(lane)
      if (desk.desktopBinding(lane) !== binding) throw new Error('The app changed. Read it again before requesting control.')
      await desk.startDesktopControl(lane)
    })()
    try { await handover }
    catch (error) {
      try { desk.assertDesktopTurnNotStopped(lane) }
      catch (stopped) { handover = undefined; throw stopped }
      throw error
    }
    context.signal?.throwIfAborted()
    try { desk.assertDesktopTurnNotStopped(lane) }
    catch (error) { handover = undefined; throw error }
    const current = desk.desktopControlStatus()
    if (current.lane !== lane || !['ready', 'running'].includes(current.state)) {
      handover = undefined
      throw new Error(`Computer control stopped: ${current.reason ?? 'control is no longer active'}. Ask the person before requesting it again.`)
    }
  }
  const FIELD = /Text(Area|Field)|ComboBox|SearchField|TextEdit|Edit\b/i
  const askSend = async (context: DesktopActionContext, snapshot: string): Promise<boolean> => {
    const name = desk.desktopBinding(lane)?.name
    let fields: Parameters<typeof shownDraft>[0]
    try { fields = desk.desktopObservation(lane, snapshot).nodes.map(node => ({ value: FIELD.test(node.controlType) ? node.value : undefined, secret: !!(node.password || node.isPassword) })) } catch {}
    return !!await context.approveAppAction?.(name ?? 'this app', 'Send', snapshot, undefined, { app: name, sending: shownDraft(fields) })
  }
  const sends = (action: { kind: string; key?: string; element?: string; x?: number; y?: number; snapshot: string; target?: { name: string; controlType?: string; element?: string } }, afterTyping = typedUnsent(lane)): boolean => {
    if (sendsKey(action)) return true
    if (action.kind === 'key' && action.key !== 'Space') return false
    if (action.kind !== 'click' && action.kind !== 'key') return false
    if (action.target && irreversibleName(action.target.name)) return true
    try {
      const view = desk.desktopObservation(lane, action.snapshot)
      if (action.kind === 'key') {
        const focused = view.nodes.find(node => node.runtimeId && node.runtimeId === view.focusedControl)
        return afterTyping || !focused || !FIELD.test(focused.controlType) && (/Button|Link|MenuItem/i.test(focused.controlType) || irreversibleName(focused.name ?? ''))
      }
      const element = action.element ?? action.target?.element
      let hit = element ? view.nodes.filter(node => node.id === element) : []
      if (!element && !action.target) {
        const frame = view.captureBounds
        if (!frame || action.x === undefined || action.y === undefined) return afterTyping
        const px = Math.round(frame.x + action.x * (frame.width - 1)), py = Math.round(frame.y + action.y * (frame.height - 1))
        hit = view.nodes.filter(node => node.bounds && px >= node.bounds.x - 1 && px <= node.bounds.x + node.bounds.width + 1 && py >= node.bounds.y - 1 && py <= node.bounds.y + node.bounds.height + 1)
      }
      if (hit.some(node => irreversibleName(node.name ?? ''))) return true
      const draft = view.nodes.some(node => FIELD.test(node.controlType) && !!node.value)
      const buttonish = action.target && !hit.length ? !action.target.controlType || /Button/i.test(action.target.controlType) : hit.some(node => /Button/i.test(node.controlType))
      if (!afterTyping) return draft && buttonish
      const types = action.target?.controlType ? [action.target.controlType] : hit.map(node => node.controlType)
      return !types.length || types.some(type => !FIELD.test(type))
    } catch { return afterTyping }
  }
  const notSent = JSON.stringify({ error: 'policy_denied', delivery: 'not_delivered', retry: 'unsafe', hint: 'Pressing Enter may send. The person did not approve it; no key was sent.' })
  const blocked = <T>(error: unknown, context: { task?: string; signal?: AbortSignal }, again: () => Promise<T>, wrap: (json: string) => T): Promise<T> =>
    desk.retryOnPermission(lane, error, context, again, wrap)
  const settledAction = async (action: DesktopAction, known: DesktopObservationDto[], context: DesktopActionContext): Promise<string> => {
    const read = async () => remember(await desk.readControlledDesktop(lane, context.signal, true))
    const signal = context.signal ? { signal: context.signal } : {}
    let result
    try {
      result = action.kind === 'scroll'
        ? await scrollPages({ delta: action.delta, snapshot: action.snapshot, ...(known.length ? { since: known.at(-1)! } : {}), read, scroll: (snapshot, sign) => desk.actOnDesktop(lane, { kind: 'scroll', snapshot, delta: sign }, context.signal), ...signal })
        : await clickSettled({ views: known, element: 'element' in action ? action.element : '', read, ...signal,
          click: (view, element) => desk.actOnDesktop(lane, { kind: 'click', snapshot: view.snapshot, element }, context.signal),
          mayRetry: mayRetryClick })
    } catch (error) { context.signal?.throwIfAborted(); if (desk.permissionDenied(error)) throw error; return JSON.stringify(await desk.permissionFailure(error, lane, { ask: context.task })) }
    if ('clicks' in result && result.clicks === 0) return JSON.stringify({ ...desktopFailure(result.message), delivery: 'not_delivered', observation: result.view })
    if (result.error) return JSON.stringify({ dispatched: true, ...await desk.permissionFailure(result.error, lane, { delivered: true, ask: context.task }), observationMayBeStale: true, requiresVerification: true })
    const extra = 'clicks' in result
      ? { ...(result.retried ? { retried: 1 } : {}), ...(result.message ? { [result.settled ? 'noEffect' : 'stillChanging']: result.message } : {}) }
      : { steps: result.steps, ...(result.reachedEnd ? { reachedEnd: true } : {}), ...(result.message ? { stillChanging: result.message } : {}) }
    return JSON.stringify({ dispatched: true, observation: result.view, requiresVerification: true, ...extra })
  }
  const guardedQuiet = quiet.map(tool => ({ ...tool, async run(args, context) {
    try { return await tool.run(args, context) }
    catch (error) { return blocked(error, context, () => tool.run(args, context), json => json) }
  } } satisfies AgentTool))
  const tools: AgentTool[] = [...guardedQuiet, ...desktopTools({
    apps: async (signal) => { signal?.throwIfAborted(); return appCatalog(desk) },
    attach: (app, signal) => desk.withDesktopActivity(lane, () => desk.openDesktopApp(lane, app, signal, true)),
    open: async (app, signal, task) => {
      const entry = process.platform === 'darwin' ? (JSON.parse(await appCatalog(desk)) as { id: string; name: string; aliases?: string[] }[]).find(one => one.id === app || one.name === app) : undefined
      return (entry && await desk.officeStartRefused([entry.name, ...(entry.aliases ?? [])], task)) || desk.withDesktopActivity(lane, () => desk.openDesktopApp(lane, app, signal))
    },
    windows: signal => listWindows(desk, signal),
    read: async (signal, app, options) => { signal?.throwIfAborted(); desk.assertDesktopTurnNotStopped(lane); if (!app && !desk.desktopBinding(lane)) throw await noAppYet(desk); const binding = await desk.bindDesktopForLane(lane, app ? { app } : {}); desk.showWorkPreview(binding); return JSON.stringify(remember(await desk.readControlledDesktop(lane, signal, false, app, false, options))) },
    look: (signal, app) => lookDesktop(desk, lane, signal, app),
    act: (action, context) => desk.withDesktopActivity(lane, async () => {
      await quietFirst(context)
      if (action.kind === 'type') typeArgs(action.text)
      if (action.kind === 'type' || action.kind === 'replace') typedFor(lane, surface(), action.reader)
      const approvedSend = sends(action)
      if (approvedSend && heldForPerson(lane, surface())) return leftForPerson
      if (approvedSend && !await askSend(context, action.snapshot)) return notSent
      const known = seen.at(-1)?.snapshot === action.snapshot ? seen : []
      if (action.kind === 'scroll' || (action.kind === 'click' && 'element' in action && known.length)) {
        const settled = await settledAction(action, known, context)
        if (approvedSend && !('error' in (JSON.parse(settled) as object))) sent(lane)
        return settled
      }
      let receipt: TypeReceipt | undefined
      try { [, receipt] = await withTypeReceipt(action.kind === 'type' ? desk.desktopBinding(lane)?.host : undefined, action.kind === 'type' ? typeArgs(action.text).text : '', () => desk.actOnDesktop(lane, action, context.signal)) }
      catch (error) { context.signal?.throwIfAborted(); if (desk.permissionDenied(error)) throw error; return JSON.stringify(await desk.permissionFailure(error, lane, { ask: context.task, ...(typedUnverified(error) ? { delivered: true } : {}) })) }
      if (approvedSend) sent(lane)
      if (action.kind === 'key' && action.key === 'Escape') return 'Computer control ended. Do not continue this turn.'
      try {
        const read = async () => remember(await desk.readControlledDesktop(lane, context.signal, true))
        const after = action.kind === 'click' || action.kind === 'type' ? await settle(read, observationKey, context.signal ? { signal: context.signal } : {}) : { view: await read(), settled: true }
        return JSON.stringify({ dispatched: true, observation: after.view, requiresVerification: true, ...(after.settled ? {} : { stillChanging: STILL_CHANGING }), ...(action.kind === 'type' ? { typed: typedReport(action.text, receipt, after.view) } : {}) })
      } catch (error) {
        context.signal?.throwIfAborted()
        return JSON.stringify({ dispatched: true, ...await desk.permissionFailure(error, lane, { delivered: true, ask: context.task }), observationMayBeStale: true, requiresVerification: true })
      }
    }),
    sequence: (all, context) => desk.withDesktopActivity(lane, async () => {
      await quietFirst(context)
      const typedBefore = (index: number) => all.slice(0, index).some(one => one.kind === 'type')
      const first = all.findIndex((action, index) => sends(action, typedUnsent(lane) || typedBefore(index)))
      const left = first >= 0 && (heldForPerson(lane, surface()) || all.slice(0, first).some(action => (action.kind === 'type' || action.kind === 'replace') && action.reader === 'people'))
      const actions = left ? all.slice(0, first) : all, send = left ? -1 : first
      if (left && !actions.length) return leftForPerson
      if (actions.some((action, index) => typedBefore(index) && sends(action, true)))
        return JSON.stringify({ error: 'policy_denied', delivery: 'not_delivered', retry: 'safe', hint: 'Typing and Enter cannot share a sequence. Type with desktop_action, check its read-back, then press Enter with desktop_action; it asks the person first. Nothing was sent.' })
      if (send >= 0 && !await askSend(context, actions[0]!.snapshot)) return notSent
      try {
        const typed = actions.filter(action => action.kind === 'type').map(action => typeArgs(action.text).text)
        for (const action of actions) if (action.kind === 'type' || action.kind === 'replace') typedFor(lane, surface(), action.reader)
        const [raw, receipt] = await withTypeReceipt(typed.length ? desk.desktopBinding(lane)?.host : undefined, typed.at(-1) ?? '', () => desk.desktopSequence(lane, actions, context.signal, mayRetryClick))
        const result = JSON.parse(raw) as Record<string, unknown>
        if (typed.length && !result['error'] && result['observation']) result['typed'] = typedReport(typed.at(-1)!, receipt, result['observation'] as DesktopObservationDto)
        if (send >= 0 && !typed.length && !result['error']) sent(lane)
        if (result['error'] && !(Number(result['dispatched']) > 0) && desk.permissionDenied(result['error'])) throw new Error(String(result['error']))
        if (result['error']) return JSON.stringify({ ...result, ...desktopFailure(result['error']), ...(Number(result['dispatched']) > 0 || typedUnverified(result['error']) ? { delivery: 'delivery_uncertain', retry: 'unsafe' } : {}) })
        return JSON.stringify(left ? { ...result, [LEFT_FOR_PERSON]: true } : result)
      } catch (error) { context.signal?.throwIfAborted(); if (desk.permissionDenied(error)) throw error; return JSON.stringify(await desk.permissionFailure(error, lane, { ask: context.task })) }
    }),
  }), ...liveDocumentTools((method, args, context) => desk.withDesktopActivity(lane, async () => { await quietFirst(context); return desk.accessLiveDocument(lane, method, args, context.signal) }))].map(tool => {
    if (!['read_desktop', 'look_desktop', 'list_windows', 'open_app', 'desktop_action', 'desktop_sequence', 'edit_live_document', 'compose_live_document'].includes(tool.name)) return tool
    return { ...tool, ...(tool.runRich ? { async runRich(args, context) {
      try { return await tool.runRich!(args, context) }
      catch (error) { return blocked(error, context, () => tool.runRich!(args, context), json => ({ text: json })) }
    } } : {}), async run(args, context) {
      try { return await tool.run(args, context) }
      catch (error) { return blocked(error, context, () => tool.run(args, context), json => json) }
    } } satisfies AgentTool
  })
  return tools.map(tool => ['open_app', 'app_set', 'app_press', 'desktop_action', 'desktop_sequence'].includes(tool.name)
    ? { ...tool, async run(args, context) { return chain.add(tool.name, args, await tool.run(args, context), context.task) } } satisfies AgentTool
    : tool)
}
