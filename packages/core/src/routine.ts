import { createCard } from './cards.js'
import type { VaultPaths } from './vault.js'
import { clearRoutinePendingWrite, markRoutinePendingWrite, markRoutineRun } from './routine-store.js'
import {
  routineBlock,
  routineSlots,
  routineStepLabel,
  validateRoutineSteps,
  writeStepIndexes,
  type Routine,
  type RoutineDriver,
  type RoutineReading,
  type RoutineRunOptions,
  type RoutineRunResult,
  type RoutineStep,
  type RoutineStepResult,
} from './routine-model.js'

export * from './routine-model.js'
export { addRoutine, listRoutines, markRoutineRun, removeRoutine, renameRoutine } from './routine-store.js'

const CARD_BODY_CAP = 24_000

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('canceled')
}

async function runStep(
  driver: RoutineDriver,
  step: RoutineStep,
  readings: RoutineReading[],
  signal?: AbortSignal,
): Promise<RoutineStepResult> {
  switch (step.kind) {
    case 'open':
      return driver.open(step.url, signal)
    case 'click':
      return driver.click(step.target, signal)
    case 'type':
      return driver.type(step.target, step.text, signal)
    case 'key':
      return driver.key(step.key, signal)
    case 'read': {
      const reading = await driver.read(signal)
      if (reading.wall) return { wall: reading.wall, acted: false }
      readings.push({ url: reading.url, title: reading.title, text: reading.text })
      return { ok: true }
    }
  }
}

function typedAndWaiting(steps: RoutineStep[], at: number): RoutineStep[] {
  const opened = steps.slice(0, at).map((step) => step.kind).lastIndexOf('open')
  const typed = steps.slice(opened + 1, at).filter((step) => step.kind === 'type')
  return [...writeStepIndexes(steps)].some((index) => index >= at) ? typed : []
}

function quote(text: string): string {
  return text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

function readingsBody(name: string, readings: RoutineReading[], now: Date): string {
  const date = now.toISOString().slice(0, 10)
  const sections = readings.map((r) => `## ${r.title || r.url}\n\nSource: ${r.url}\n\n${quote(r.text)}`)
  return `# ${name} — ${date}\n\n${sections.join('\n\n')}`.slice(0, CARD_BODY_CAP)
}

export async function runRoutine(
  paths: VaultPaths,
  driver: RoutineDriver,
  routine: Routine,
  options: RoutineRunOptions = {},
): Promise<RoutineRunResult> {
  const now = options.now ?? (() => new Date())
  const invalid = routine.task ? 'This task needs a connected bot, not recorded-step replay.' : validateRoutineSteps(routine.steps)
  const readings: RoutineReading[] = []
  let posted = false
  const finish = async (result: RoutineRunResult): Promise<RoutineRunResult> => {
    const outcome = result.ok ? 'done' : result.error === 'canceled' ? 'aborted' : 'failed'
    await markRoutineRun(paths, routine.id, outcome, now(), posted).catch(() => undefined)
    return options.signal?.aborted ? { ok: false, readings, error: 'canceled' } : result
  }
  if (invalid) return finish({ ok: false, readings, error: invalid })
  const blocked = options.force ? null : routineBlock(routine, now())
  if (blocked) return { ok: false, readings, blocked }
  const unfilled = routineSlots(routine.steps)
  if (unfilled.length > 0)
    return finish({
      ok: false,
      readings,
      error: `nothing was filled in for ${unfilled.join(', ')} — look for what belongs there (search_memory), and ask the person only if it is not there`,
    })
  const writeSteps = writeStepIndexes(routine.steps)
  let approved = false
  let unsettled: string | null = null
  const notKnown = (): Promise<RoutineRunResult> =>
    finish({ ok: false, readings, error: `"${unsettled}" was done once and the page then asked for the person — it was not done again, and whether it went through is not known; check the website` })
  try {
    const total = routine.steps.length
    for (let i = 0; i < total; i++) {
      const step = routine.steps[i]!
      checkAbort(options.signal)
      const label = routineStepLabel(step)
      options.onStep?.(i, total, label)
      if (writeSteps.has(i))
        await markRoutinePendingWrite(paths, routine.id, { at: now().toISOString(), step: i, label })
      if (!approved && writeSteps.has(i) && step.kind === 'click') {
        const filled = routine.steps
          .filter((one): one is Extract<RoutineStep, { kind: 'type' }> => one.kind === 'type')
          .map((one) => ({ label: one.target.text ?? 'field', text: one.text }))
        const verdict = options.onSubmit
          ? await options.onSubmit({ routine: routine.name, routineId: routine.id, url: driver.location?.() ?? null, filled })
          : 'cancel'
        checkAbort(options.signal)
        if (verdict !== 'approve' && verdict !== 'always') {
          await clearRoutinePendingWrite(paths, routine.id)
          return finish({ ok: false, readings, error: 'stopped before submitting — nothing was posted' })
        }
        approved = true
      }
      let result = await runStep(driver, step, readings, options.signal)
      if ('wall' in result) {
        const verdict = (await options.onWall?.({ wall: result.wall })) ?? 'skip'
        checkAbort(options.signal)
        if (verdict !== 'resolved')
          return finish({ ok: false, readings, error: 'stopped at a page that needs a person' })
        const typed = typedAndWaiting(routine.steps, i)
        if (result.acted) {
          unsettled = label
          if (!writeSteps.has(i) && typed.length === 0) continue
          if (writeSteps.has(i) && step.kind === 'click') posted = true
          return notKnown()
        }
        for (const one of [...typed, step]) {
          result = await runStep(driver, one, readings, options.signal)
          if (!('ok' in result) || !result.ok) break
        }
        const address = driver.location?.()
        if ('wall' in result && !result.acted && address && typed.length === 0) {
          const reopened = await driver.open(address, options.signal)
          result = 'wall' in reopened || !reopened.ok ? reopened : await runStep(driver, step, readings, options.signal)
        }
        if ('wall' in result)
          return finish({ ok: false, readings, error: 'the page still wants a login — the routine stopped there' })
      }
      if (!result.ok && unsettled) return notKnown()
      if (!result.ok) return finish({ ok: false, readings, error: result.error ?? 'a step failed',
        ...(result.recoverable && !posted && ![...writeSteps].some(index => index <= i) && !options.signal?.aborted ? { resumeFrom: i } : {}),
      })
      if (step.kind === 'click' || step.kind === 'type') unsettled = null
      if (writeSteps.has(i) && step.kind === 'click') posted = true
    }
    if (unsettled) return notKnown()
    if (readings.length === 0) return finish({ ok: true, readings })
    const card = await createCard(
      paths,
      {
        cardType: 'new-note',
        targets: [],
        rationale: `routine: ${routine.name}`.slice(0, 160),
        proposed: readingsBody(routine.name, readings, now()),
        job: 'J1',
      },
      now(),
    )
    return finish({ ok: true, readings, cardId: card.id })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return finish({ ok: false, readings, error: message })
  }
}
