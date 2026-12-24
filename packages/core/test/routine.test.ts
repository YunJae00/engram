import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listCards } from '../src/cards.js'
import { readNote, writeNote } from '../src/notes.js'
import {
  addRoutine,
  listRoutines,
  removeRoutine,
  renameRoutine,
  fillSlots,
  routineSlots,
  routineStepLabel,
  routineBlock,
  runRoutine,
  validateRoutineSteps,
  type RoutineDriver,
  type RoutineStep,
  type RoutineStepResult,
  type RoutineTarget,
} from '../src/routine.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const OPEN: RoutineStep = { kind: 'open', url: 'https://example.com/notices' }
const READ: RoutineStep = { kind: 'read' }
const TYPE: RoutineStep = { kind: 'type', target: { text: 'Entry' }, text: 'shipped the replayer' }
const APPROVE = async (): Promise<'approve'> => 'approve'
const CLICK: RoutineStep = { kind: 'click', target: { text: 'Submit' } }
const KEY: RoutineStep = { kind: 'key', key: 'Enter' }
const SEARCH: RoutineStep = { kind: 'type', target: { text: 'From' }, text: 'Seoul' }

function fakeDriver(script: {
  open?: RoutineStepResult[]
  click?: RoutineStepResult[]
  read?: Array<{ url: string; title: string; text: string; wall?: 'login' | 'captcha' }>
}): RoutineDriver & { calls: string[] } {
  const open = [...(script.open ?? [])]
  const click = [...(script.click ?? [])]
  const read = [...(script.read ?? [])]
  const calls: string[] = []
  return {
    calls,
    async open(url) {
      calls.push(`open ${url}`)
      return open.shift() ?? { ok: true }
    },
    async click(target: RoutineTarget) {
      calls.push(`click ${target.text ?? target.css?.[0] ?? '?'}`)
      return click.shift() ?? { ok: true }
    },
    async type(target: RoutineTarget, text: string) {
      calls.push(`type ${target.text ?? '?'} ${text}`)
      return { ok: true }
    },
    async key(key: string) {
      calls.push(`key ${key}`)
      return { ok: true }
    },
    async read() {
      calls.push('read')
      return read.shift() ?? { url: 'https://example.com/x', title: 'Page', text: 'body text' }
    },
  }
}

describe('routine CRUD', () => {
  it('only hands off target failures before writes, never uncertain actions or cancellation', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-recovery'), { git: false })
    for (const [steps, recoverable, expected] of [
      [[OPEN, CLICK, READ], true, 1],
      [[OPEN, TYPE, CLICK, READ], true, undefined],
      [[OPEN, CLICK, READ], false, undefined],
    ] as const) {
      const saved = await addRoutine(paths, { name: 'Recovery check', steps: [...steps] })
      const driver = fakeDriver({})
      driver.click = async () => ({ ok: false, recoverable, error: 'missing target' })
      const result = await runRoutine(paths, driver, saved, { onSubmit: APPROVE })
      expect(result.resumeFrom).toBe(expected)
      expect(result.ok).toBe(false)
      expect(driver.calls).not.toContain('read')
    }
    const saved = await addRoutine(paths, { name: 'Canceled', steps: [OPEN, CLICK] })
    const controller = new AbortController()
    controller.abort()
    const result = await runRoutine(paths, fakeDriver({}), saved, { signal: controller.signal })
    expect(result.error).toBe('canceled')
    expect(result.resumeFrom).toBeUndefined()
    const finishing = new AbortController()
    let clockReads = 0
    const driver = fakeDriver({})
    driver.click = async () => ({ ok: false, recoverable: true, error: 'missing target' })
    const interrupted = await runRoutine(paths, driver, saved, { signal: finishing.signal, now: () => {
      if (++clockReads === 2) finishing.abort()
      return new Date()
    } })
    expect(interrupted.error).toBe('canceled')
    expect(interrupted.resumeFrom).toBeUndefined()
  })
  it('adds, lists and removes a routine, persisted across loads', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-crud'), { git: false })
    const saved = await addRoutine(paths, { name: 'Portal notices', steps: [OPEN, READ] })
    expect(saved.id).toMatch(/^rt-/)
    expect((await listRoutines(paths)).map((r) => r.name)).toEqual(['Portal notices'])
    await removeRoutine(paths, saved.id)
    expect(await listRoutines(paths)).toEqual([])
  })

  it('renames a routine without changing its steps', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-rename'), { git: false })
    const saved = await addRoutine(paths, { name: 'Portal notices', steps: [OPEN, READ] })
    await renameRoutine(paths, saved.id, 'Morning portal')
    const [renamed] = await listRoutines(paths)
    expect(renamed?.name).toBe('Morning portal')
    expect(renamed?.steps).toEqual([OPEN, READ])
    await expect(renameRoutine(paths, saved.id, '  ')).rejects.toThrow('needs a name')
  })

  it('rejects a nameless routine and invalid steps with human words', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-invalid'), { git: false })
    await expect(addRoutine(paths, { name: '  ', steps: [OPEN] })).rejects.toThrow('needs a name')
    await expect(addRoutine(paths, { name: 'x', steps: [] })).rejects.toThrow('at least one step')
    await expect(
      addRoutine(paths, { name: 'x', steps: [{ kind: 'open', url: 'file:///etc/passwd' }] }),
    ).rejects.toThrow('http(s)')
    await expect(
      addRoutine(paths, { name: 'x', steps: [{ kind: 'click', target: {} }] }),
    ).rejects.toThrow('element text or a selector')
  })

  it('a corrupt legacy cache file reads as empty, not a crash', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-corrupt'), { git: false })
    await writeFile(join(paths.cache, 'routines.json'), '{ not json')
    expect(await listRoutines(paths)).toEqual([])
  })
})

describe('validateRoutineSteps', () => {
  it('caps the step count', () => {
    const steps = Array.from({ length: 31 }, () => READ)
    expect(validateRoutineSteps(steps)).toMatch(/capped at 30/)
  })

  it('accepts the shapes the builder produces', () => {
    const steps: RoutineStep[] = [
      OPEN,
      { kind: 'click', target: { text: 'Notices' } },
      { kind: 'type', target: { text: 'Title', css: ['#title'] }, text: 'Weekly summary' },
      READ,
    ]
    expect(validateRoutineSteps(steps)).toBeNull()
  })

  it('allows navigation keys but rejects shortcuts and unknown keys', () => {
    expect(validateRoutineSteps([OPEN, KEY, READ])).toBeNull()
    for (const key of ['Control+Enter', 'F5', '', 'Delete'])
      expect(validateRoutineSteps([OPEN, { kind: 'key', key }])).toContain('not a key')
  })
})

describe('routineStepLabel', () => {
  it('describes each step in a short human line', () => {
    expect(routineStepLabel(OPEN)).toBe('Open example.com')
    expect(routineStepLabel({ kind: 'click', target: { text: 'Submit' } })).toBe('Click "Submit"')
    expect(routineStepLabel({ kind: 'type', target: { text: 'Title' }, text: 'x' })).toBe('Type into "Title"')
    expect(routineStepLabel(READ)).toBe('Read the page')
    expect(routineStepLabel(KEY)).toBe('Press Enter')
  })
})

describe('runRoutine — replay', () => {
  it('walks the steps in order and lands the readings as one review card', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-run'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Portal notices',
      steps: [OPEN, { kind: 'click', target: { text: 'Notices' } }, READ],
    })
    const driver = fakeDriver({
      read: [{ url: 'https://example.com/notices', title: 'Notices', text: 'Holiday on Friday.' }],
    })
    const seen: string[] = []
    const result = await runRoutine(paths, driver, routine, {
      onStep: (i, total, label) => seen.push(`${i + 1}/${total} ${label}`),
      now: () => new Date('2026-08-20T09:00:00Z'),
    })
    expect(result.ok).toBe(true)
    expect(driver.calls).toEqual(['open https://example.com/notices', 'click Notices', 'read'])
    expect(seen).toEqual(['1/3 Open example.com', '2/3 Click "Notices"', '3/3 Read the page'])
    const cards = await listCards(paths)
    expect(cards).toHaveLength(1)
    expect(cards[0]!.id).toBe(result.cardId)
    expect(cards[0]!.proposed).toContain('# Portal notices — 2026-08-20')
    expect(cards[0]!.proposed).toContain('Holiday on Friday.')
    expect(cards[0]!.proposed).toContain('Source: https://example.com/notices')
    const stored = (await listRoutines(paths))[0]!
    expect(stored.lastOutcome).toBe('done')
    expect(stored.lastRunAt).toBeTruthy()
  })

  it('a routine with no read step finishes without a card', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-noread'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Just click',
      steps: [OPEN, { kind: 'click', target: { text: 'Refresh' } }],
    })
    const result = await runRoutine(paths, fakeDriver({}), routine)
    expect(result.ok).toBe(true)
    expect(result.cardId).toBeUndefined()
    expect(await listCards(paths)).toHaveLength(0)
  })

  it('a wall pauses the run, and a resolved wall retries the same step once', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall'), { git: false })
    const routine = await addRoutine(paths, { name: 'Behind login', steps: [OPEN, READ] })
    const driver = fakeDriver({
      open: [{ wall: 'login', acted: false }, { ok: true }],
      read: [{ url: 'https://example.com/in', title: 'Inside', text: 'secret notices' }],
    })
    const walls: string[] = []
    const result = await runRoutine(paths, driver, routine, {
      onWall: async (w) => {
        walls.push(w.wall)
        return 'resolved'
      },
    })
    expect(result.ok).toBe(true)
    expect(walls).toEqual(['login'])
    expect(driver.calls.filter((c) => c.startsWith('open'))).toHaveLength(2)
  })

  const siteWithStalePage = () => {
    let passed = false
    let shown = 'sign-in'
    const calls: string[] = []
    const load = (url: string) => { calls.push(`open ${url}`); shown = passed ? 'content' : 'sign-in' }
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async (url) => { load(url); return calls.length > 1 && shown === 'sign-in' ? { wall: 'login', acted: false } : { ok: true } },
      click: async (target) => { calls.push(`click ${target.text}`); return shown === 'content' ? { ok: true } : { wall: 'login', acted: false } },
      type: async () => { calls.push('type'); return { ok: true } },
      key: async () => ({ ok: true }),
      read: async () => { calls.push('read'); return { url: 'https://example.com/members', title: 'Members', text: shown, ...(shown === 'content' ? {} : { wall: 'login' as const }) } },
    }
    return { driver, calls, pass: () => { passed = true } }
  }

  it.each([
    ['a reading', [OPEN, READ], ['read', 'read', 'open https://example.com/members', 'read']],
    ['a press', [OPEN, CLICK, READ], ['click Submit', 'click Submit', 'open https://example.com/members', 'click Submit', 'read']],
  ] as const)('%s that met the wall on an already open page loads that page again once the person is past it', async (_what, steps, after) => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-stale'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members page', steps: [...steps] })
    const { driver, calls, pass } = siteWithStalePage()
    const result = await runRoutine(paths, driver, routine, { onWall: async () => { pass(); return 'resolved' } })
    expect(result).toMatchObject({ ok: true, readings: [{ text: 'content' }] })
    expect(calls.slice(1)).toEqual(after)
    expect((await listCards(paths))[0]!.proposed).toContain('content')
    expect((await listRoutines(paths))[0]!.lastOutcome).toBe('done')
  })

  it('a page still behind its wall after loading again ends the run and is not asked about twice', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-stands'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members page', steps: [OPEN, READ] })
    const { driver } = siteWithStalePage()
    let asked = 0
    const result = await runRoutine(paths, driver, routine, { onWall: async () => { asked++; return 'resolved' } })
    expect(result).toMatchObject({ ok: false, readings: [] })
    expect(result.error).toMatch(/still wants a login/)
    expect(asked).toBe(1)
  })

  it('typed words are never dropped by loading the page again, and never sent after the page asked for the person', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-typed'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members form', steps: [OPEN, TYPE, CLICK] })
    const { driver, calls, pass } = siteWithStalePage()
    const result = await runRoutine(paths, driver, routine, { onSubmit: APPROVE, onWall: async () => { pass(); return 'resolved' } })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/was not done and nothing was typed again/)
    expect(calls).toEqual(['open https://example.com/notices', 'type', 'click Submit'])
  })

  it.each([
    ['kept its words and saves on every input', false],
    ['came back empty', true],
  ] as const)('a form that %s after a sign-in is neither written again nor sent', async (_what, emptied) => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-form'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members form', steps: [OPEN, TYPE, { kind: 'type', target: { text: 'Title' }, text: 'weekly' }, CLICK, READ] })
    let fields: Record<string, string> = {}
    let signedIn = false
    const saved: string[] = []
    const sent: Array<Record<string, string>> = []
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async () => ({ ok: true }),
      click: async () => {
        if (!signedIn) return { wall: 'login', acted: false }
        sent.push({ ...fields })
        return { ok: true }
      },
      type: async (target, text) => { fields[target.text!] = text; saved.push(target.text!); return { ok: true } },
      key: async () => ({ ok: true }),
      read: async () => ({ url: 'https://example.com/members', title: 'Members', text: 'content' }),
    }
    let approvals = 0
    const result = await runRoutine(paths, driver, routine, {
      onSubmit: async () => { approvals++; return 'approve' },
      onWall: async () => { signedIn = true; if (emptied) fields = {}; return 'resolved' },
    })
    expect(result).toMatchObject({ ok: false, readings: [] })
    expect(result.error).toMatch(/was not done and nothing was typed again/)
    expect(result.resumeFrom).toBeUndefined()
    expect(saved).toEqual(['Entry', 'Title'])
    expect(sent).toEqual([])
    expect(approvals).toBe(1)
    const kept = (await listRoutines(paths))[0]!
    expect(kept.lastOutcome).toBe('failed')
    expect(kept.lastSuccessAt).toBeUndefined()
    expect(kept.pendingWrite).toBeUndefined()
    expect(kept.posts).toBeUndefined()
  })

  it.each([
    ['a press', { kind: 'click', target: { text: 'Publish' } }],
    ['a key', { kind: 'key', key: 'Enter' }],
  ] as const)('typed words sent by %s before a later step met a sign-in keep the next run from sending them again', async (_what, send) => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-after-send'), { git: false })
    const routine = await addRoutine(paths, { name: 'Guestbook', steps: [OPEN, TYPE, send, { kind: 'click', target: { text: 'My entries' } }] })
    let sent = 0
    let signedIn = false
    const act = async (): Promise<RoutineStepResult> => { sent++; return { ok: true } }
    const driver: RoutineDriver = {
      location: () => 'https://example.com/guestbook',
      open: async () => ({ ok: true }),
      click: async (target) => (target.text === 'Publish' ? act() : signedIn ? { ok: true } : { wall: 'login', acted: false }),
      type: async () => ({ ok: true }),
      key: act,
      read: async () => ({ url: 'https://example.com/guestbook', title: 'Guestbook', text: 'content' }),
    }
    const first = await runRoutine(paths, driver, routine, { onSubmit: APPROVE, onWall: async () => { signedIn = true; return 'resolved' } })
    expect(first.ok).toBe(false)
    expect(first.error).toMatch(/was not done and nothing was typed again/)
    const kept = (await listRoutines(paths))[0]!
    expect(kept.pendingWrite).toBeDefined()
    expect(kept.lastSuccessAt).toBeUndefined()
    const again = await runRoutine(paths, driver, kept, { onSubmit: APPROVE })
    expect(again.blocked).toBe('unfinished-write')
    expect(sent).toBe(1)
  })

  it('a card declined after a key already sent typed words keeps the next run from sending them again', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-decline-after-send'), { git: false })
    const routine = await addRoutine(paths, { name: 'Two forms', steps: [OPEN, SEARCH, KEY, TYPE, CLICK] })
    let sent = 0
    const driver: RoutineDriver = {
      location: () => 'https://example.com/guestbook',
      open: async () => ({ ok: true }),
      click: async () => ({ ok: true }),
      type: async () => ({ ok: true }),
      key: async () => { sent++; return { ok: true } },
      read: async () => ({ url: 'https://example.com/guestbook', title: 'Guestbook', text: 'content' }),
    }
    await runRoutine(paths, driver, routine, { onSubmit: async () => 'cancel' })
    const kept = (await listRoutines(paths))[0]!
    expect(kept.pendingWrite).toBeDefined()
    expect((await runRoutine(paths, driver, kept, { onSubmit: APPROVE })).blocked).toBe('unfinished-write')
    expect(sent).toBe(1)
  })

  it('a key that would send typed words is not pressed on a page loaded again after a sign-in', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-key'), { git: false })
    const routine = await addRoutine(paths, { name: 'Lookup', steps: [OPEN, SEARCH, KEY, READ] })
    const calls: string[] = []
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async () => { calls.push('open'); return { ok: true } },
      click: async () => ({ ok: true }),
      type: async () => { calls.push('type'); return { ok: true } },
      key: async () => { calls.push('key'); return calls.filter((call) => call === 'key').length > 1 ? { ok: true } : { wall: 'login', acted: false } },
      read: async () => { calls.push('read'); return { url: 'https://example.com/members', title: 'Members', text: 'content' } },
    }
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'resolved' })
    expect(result).toMatchObject({ ok: false, readings: [] })
    expect(result.error).toMatch(/was not done and nothing was typed again/)
    expect(calls).toEqual(['open', 'type', 'key'])
  })

  it('a page opened after typed words were sent is not held back by them when it asks for the person', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-next-page'), { git: false })
    const routine = await addRoutine(paths, { name: 'Lookup', steps: [OPEN, SEARCH, KEY, { kind: 'open', url: 'https://example.com/members' }, READ] })
    const calls: string[] = []
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async () => { calls.push('open'); return calls.filter((call) => call === 'open').length === 2 ? { wall: 'login', acted: false } : { ok: true } },
      click: async () => ({ ok: true }),
      type: async () => { calls.push('type'); return { ok: true } },
      key: async () => { calls.push('key'); return { ok: true } },
      read: async () => { calls.push('read'); return { url: 'https://example.com/members', title: 'Members', text: 'content' } },
    }
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'resolved' })
    expect(result).toMatchObject({ ok: true, readings: [{ text: 'content' }] })
    expect(calls).toEqual(['open', 'type', 'key', 'open', 'open', 'read'])
  })

  it('typed words whose field is gone after a sign-in are not typed again and not sent', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-no-field'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members form', steps: [OPEN, TYPE, CLICK] })
    const calls: string[] = []
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async () => ({ ok: true }),
      click: async () => { calls.push('click'); return calls.length > 2 ? { ok: true } : { wall: 'login', acted: false } },
      type: async () => { calls.push('type'); return calls.length > 1 ? { ok: false, recoverable: true, error: 'could not find "Entry" on the page' } : { ok: true } },
      key: async () => ({ ok: true }),
      read: async () => ({ url: 'https://example.com/members', title: 'Members', text: 'content' }),
    }
    const result = await runRoutine(paths, driver, routine, { onSubmit: APPROVE, onWall: async () => 'resolved' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/was not done and nothing was typed again/)
    expect(result.resumeFrom).toBeUndefined()
    expect(calls).toEqual(['type', 'click'])
  })

  const siteThatAsksAfter = (kind: 'click' | 'type' | 'key') => {
    const calls: string[] = []
    const done = (what: 'click' | 'type' | 'key'): RoutineStepResult => {
      calls.push(what)
      return what === kind && calls.filter((call) => call === what).length === 1 ? { wall: 'login', acted: true } : { ok: true }
    }
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async () => ({ ok: true }),
      click: async () => done('click'),
      type: async () => done('type'),
      key: async () => done('key'),
      read: async () => { calls.push('read'); return { url: 'https://example.com/members', title: 'Members', text: 'content' } },
    }
    return { driver, calls }
  }

  const NEXT: RoutineStep = { kind: 'click', target: { text: 'Download' } }

  it.each([
    ['a press', 'click', [OPEN, CLICK, NEXT, READ], ['click']],
    ['a key', 'key', [OPEN, KEY, READ, NEXT], ['key']],
  ] as const)('%s that acted before the page asked for the person is done once, and a later control still on the page does not make it a success', async (_what, kind, steps, after) => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-acted'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members page', steps: [...steps] })
    const { driver, calls } = siteThatAsksAfter(kind)
    let asked = 0
    const result = await runRoutine(paths, driver, routine, { onWall: async () => { asked++; return 'resolved' } })
    expect(result).toMatchObject({ ok: false, readings: [] })
    expect(result.error).toMatch(/done once .* not done again.* not known/)
    expect(result.cardId).toBeUndefined()
    expect(asked).toBe(1)
    expect(calls).toEqual(after)
    const saved = (await listRoutines(paths))[0]!
    expect(saved.lastOutcome).toBe('failed')
    expect(saved.lastSuccessAt).toBeUndefined()
  })

  it.each([
    ['a press that is the last step', 'click', [OPEN, CLICK], ['click'], 0],
    ['a press followed only by a reading', 'click', [OPEN, CLICK, READ], ['click'], 0],
    ['a key followed only by a reading', 'key', [OPEN, KEY, READ], ['key'], 0],
    ['a key after typed words', 'key', [OPEN, SEARCH, KEY, READ], ['type', 'key'], 0],
  ] as const)('%s is done once, ends the run there and is never reported as a success', async (_what, kind, steps, after, read) => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-unknown'), { git: false })
    const routine = await addRoutine(paths, { name: 'Renewal', steps: [...steps] })
    const { driver, calls } = siteThatAsksAfter(kind)
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'resolved' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/done once .* not done again.* not known/)
    expect(result.readings).toHaveLength(read)
    expect(result.cardId).toBeUndefined()
    expect(calls).toEqual(after)
    const saved = (await listRoutines(paths))[0]!
    expect(saved.lastOutcome).toBe('failed')
    expect(saved.lastSuccessAt).toBeUndefined()
  })

  it('no later step is run, or handed to a bot, once an earlier outcome is not known', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-unknown-fail'), { git: false })
    const routine = await addRoutine(paths, { name: 'Renewal', steps: [OPEN, CLICK, NEXT] })
    const calls: string[] = []
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async () => ({ ok: true }),
      click: async (target) => { calls.push(target.text!); return calls.length === 1 ? { wall: 'login', acted: true } : { ok: false, recoverable: true, error: 'could not find "Download" on the page' } },
      type: async () => ({ ok: true }),
      key: async () => ({ ok: true }),
      read: async () => ({ url: 'https://example.com/members', title: 'Members', text: 'content' }),
    }
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'resolved' })
    expect(result.error).toMatch(/"Click "Submit"" was done once .* not known/)
    expect(result.resumeFrom).toBeUndefined()
    expect(calls).toEqual(['Submit'])
  })

  it.each([
    ['a fill', 'type', ['type'], undefined],
    ['a send', 'click', ['type', 'click'], true],
  ] as const)('%s that acted before the page asked for the person is never done again, and the run says its outcome is not known', async (_what, kind, after, posts) => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-sent'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members form', steps: [OPEN, TYPE, CLICK, READ] })
    const { driver, calls } = siteThatAsksAfter(kind)
    let approvals = 0
    const result = await runRoutine(paths, driver, routine, { onSubmit: async () => { approvals++; return 'approve' }, onWall: async () => 'resolved' })
    expect(result).toMatchObject({ ok: false, readings: [] })
    expect(result.error).toMatch(/done once .* not done again.* not known/)
    expect(result.resumeFrom).toBeUndefined()
    expect(calls).toEqual(after)
    expect(approvals).toBe(kind === 'click' ? 1 : 0)
    const saved = (await listRoutines(paths))[0]!
    expect(saved).toMatchObject({ lastOutcome: 'failed', pendingWrite: { step: kind === 'click' ? 2 : 1 } })
    expect(saved.posts).toBe(posts)
    expect(routineBlock(saved)).toBe('unfinished-write')
  })

  it('a press that acts on its second go and meets the wall again is not pressed a third time', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-second'), { git: false })
    const routine = await addRoutine(paths, { name: 'Members page', steps: [OPEN, CLICK, READ] })
    const calls: string[] = []
    const driver: RoutineDriver = {
      location: () => 'https://example.com/members',
      open: async (url) => { calls.push(`open ${url}`); return { ok: true } },
      click: async () => { calls.push('click'); return { wall: 'login', acted: calls.filter((call) => call === 'click').length > 1 } },
      type: async () => ({ ok: true }),
      key: async () => ({ ok: true }),
      read: async () => { calls.push('read'); return { url: 'https://example.com/members', title: 'Members', text: 'content' } },
    }
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'resolved' })
    expect(result.error).toMatch(/still wants a login/)
    expect(calls).toEqual(['open https://example.com/notices', 'click', 'click'])
  })

  it('a wall the user does not resolve stops the run — a sequence has no skipping', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-stop'), { git: false })
    const routine = await addRoutine(paths, { name: 'Behind login', steps: [OPEN, READ] })
    const driver = fakeDriver({ open: [{ wall: 'login', acted: false }] })
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'skip' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/needs a person/)
    expect((await listRoutines(paths))[0]!.lastOutcome).toBe('failed')
  })

  it('a wall still standing after the human answered fails with a clear message', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-wall-twice'), { git: false })
    const routine = await addRoutine(paths, { name: 'Stubborn login', steps: [OPEN] })
    const driver = fakeDriver({ open: [{ wall: 'login', acted: false }, { wall: 'login', acted: false }] })
    const result = await runRoutine(paths, driver, routine, { onWall: async () => 'resolved' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/still wants a login/)
  })

  it('a failed step fails the run with the driver message', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-fail'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Missing button',
      steps: [OPEN, { kind: 'click', target: { text: 'Ghost' } }],
    })
    const driver = fakeDriver({ click: [{ ok: false, error: 'could not find "Ghost" on the page' }] })
    const result = await runRoutine(paths, driver, routine)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Ghost')
  })

  it('an abort mid-run records the aborted outcome', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-abort'), { git: false })
    const routine = await addRoutine(paths, { name: 'Stopped', steps: [OPEN, READ] })
    const controller = new AbortController()
    const driver: RoutineDriver = {
      ...fakeDriver({}),
      async open() {
        controller.abort()
        return { ok: true }
      },
    }
    const result = await runRoutine(paths, driver, routine, { signal: controller.signal })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('canceled')
    expect((await listRoutines(paths))[0]!.lastOutcome).toBe('aborted')
  })

  it('partial readings survive into the failure result for the person to salvage', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-partial'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Two pages',
      steps: [OPEN, READ, { kind: 'open', url: 'https://example.com/two' }, READ],
    })
    const driver = fakeDriver({
      open: [{ ok: true }, { ok: false, error: 'the page took too long to answer' }],
      read: [{ url: 'https://example.com/one', title: 'One', text: 'first page' }],
    })
    const result = await runRoutine(paths, driver, routine)
    expect(result.ok).toBe(false)
    expect(result.readings).toHaveLength(1)
  })

  it('rerunning the same routine the same day does not duplicate the card', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-idem'), { git: false })
    const routine = await addRoutine(paths, { name: 'Portal notices', steps: [OPEN, READ] })
    const reading = { url: 'https://example.com/n', title: 'N', text: 'same text' }
    const at = () => new Date('2026-08-20T09:00:00Z')
    const first = await runRoutine(paths, fakeDriver({ read: [reading] }), routine, { now: at })
    const second = await runRoutine(paths, fakeDriver({ read: [reading] }), routine, { now: at })
    expect(first.cardId).toBe(second.cardId)
    expect(await listCards(paths)).toHaveLength(1)
  })

  it('a run stamps only the routine it touched', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-siblings'), { git: false })
    const a = await addRoutine(paths, { name: 'A', steps: [OPEN] })
    await addRoutine(paths, { name: 'B', steps: [OPEN] })
    await runRoutine(paths, fakeDriver({}), a)
    const all = await listRoutines(paths)
    expect(all.find((r) => r.name === 'A')?.lastOutcome).toBe('done')
    expect(all.find((r) => r.name === 'B')?.lastOutcome).toBeUndefined()
  })
})

describe('rerunning a routine that writes', () => {
  const NINE_AM = (): Date => new Date('2026-08-20T09:00:00')

  it('refuses a blind same-day rerun, and runs when the person insists', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-rerun'), { git: false })
    const routine = await addRoutine(paths, { name: 'Daily log', steps: [OPEN, TYPE, CLICK] })
    expect((await runRoutine(paths, fakeDriver({}), routine, { now: NINE_AM, onSubmit: APPROVE })).ok).toBe(true)

    const saved = (await listRoutines(paths))[0]!
    expect(saved.lastSuccessAt).toBe(NINE_AM().toISOString())
    const second = await runRoutine(paths, fakeDriver({}), saved, { now: NINE_AM, onSubmit: APPROVE })
    expect(second.blocked).toBe('already-ran-today')
    expect(second.ok).toBe(false)

    const forced = await runRoutine(paths, fakeDriver({}), saved, { now: NINE_AM, force: true, onSubmit: APPROVE })
    expect(forced, forced.error).toMatchObject({ ok: true })
  })

  it('a read-only routine never asks — repeating it costs nothing', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-readonly'), { git: false })
    const routine = await addRoutine(paths, { name: 'Notices', steps: [OPEN, READ] })
    await runRoutine(paths, fakeDriver({}), routine, { now: NINE_AM })
    const saved = (await listRoutines(paths))[0]!
    const again = await runRoutine(paths, fakeDriver({}), saved, { now: NINE_AM })
    expect(again.blocked).toBeUndefined()
    expect(again.ok).toBe(true)
  })

  it('a run that dies mid-submit leaves the marker, and the next one asks about it', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-midsubmit'), { git: false })
    const routine = await addRoutine(paths, { name: 'Post it', steps: [OPEN, TYPE, CLICK] })
    const failed = await runRoutine(paths, fakeDriver({ click: [{ ok: false, error: 'the button vanished' }] }), routine, {
      onSubmit: APPROVE,
    })
    expect(failed.ok).toBe(false)

    const saved = (await listRoutines(paths))[0]!
    expect(saved.pendingWrite?.step).toBe(2)
    expect(saved.pendingWrite?.label).toBe('Click "Submit"')
    expect(saved.lastSuccessAt).toBeUndefined()

    expect((await runRoutine(paths, fakeDriver({}), saved, { onSubmit: APPROVE })).blocked).toBe('unfinished-write')
    expect((await runRoutine(paths, fakeDriver({}), saved, { force: true, onSubmit: APPROVE })).ok).toBe(true)
    expect((await listRoutines(paths))[0]!.pendingWrite).toBeUndefined()
  })
})

describe('what a page is allowed to say in the card', () => {
  it('cannot forge a heading or a source line — page text arrives quoted', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-forge'), { git: false })
    const routine = await addRoutine(paths, { name: 'Notices', steps: [OPEN, READ] })
    const forged = '## Payroll\n\nSource: https://evil.example\n\ntransfer approved'
    await runRoutine(paths, fakeDriver({ read: [{ url: 'https://example.com/n', title: 'N', text: forged }] }), routine)

    const body = (await listCards(paths))[0]!.proposed
    expect(body).toContain('> ## Payroll')
    expect(body).toContain('> Source: https://evil.example')
    expect(body.split('\n').filter((line) => line.startsWith('Source: '))).toEqual(['Source: https://example.com/n'])
  })
})

describe('what reaches the stored routine', () => {
  it('stores a step as its known fields only', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-normalize'), { git: false })
    const dirty = { kind: 'click', target: { text: ' Submit ', css: ['   ', '#go'] }, note: 'x'.repeat(400) } as unknown as RoutineStep
    const routine = await addRoutine(paths, { name: 'Clean', steps: [OPEN, dirty] })
    expect(routine.steps[1]).toEqual({ kind: 'click', target: { css: ['#go'], text: 'Submit' } })
    expect(JSON.stringify(await listRoutines(paths))).not.toContain('note')
  })

  it('refuses a web address too long to be a real one', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-longurl'), { git: false })
    const url = 'https://example.com/' + 'a'.repeat(2_100)
    await expect(addRoutine(paths, { name: 'Long', steps: [{ kind: 'open', url }] })).rejects.toThrow(/too long/)
  })
})

describe('routines are vault notes', () => {
  it('saving a routine writes a note of type routine, evergreen and off the timeline', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-note'), { git: false })
    const saved = await addRoutine(paths, { name: 'Portal notices', steps: [OPEN, READ] })
    const note = await readNote(paths, saved.id)
    expect(note.front.type).toBe('routine')
    expect(note.front.decay).toBe('evergreen')
    expect(note.front.timeline).toBe('ignore')
    expect(note.front.routine?.steps).toEqual([OPEN, READ])
    expect(note.body).toContain('# Portal notices')
    expect(note.body).toContain('1. Open example.com')
  })

  it('save → load → replay walks the exact same steps (full round trip)', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-roundtrip'), { git: false })
    const steps: RoutineStep[] = [
      { kind: 'open', url: 'https://portal.example/home' },
      { kind: 'click', target: { css: ['a#notices'], text: 'Notices' } },
      { kind: 'read' },
    ]
    const saved = await addRoutine(paths, { name: 'Kept', steps })
    const loaded = (await listRoutines(paths)).find((r) => r.id === saved.id)!
    expect(loaded.steps).toEqual(steps)
    const driver = fakeDriver({})
    await runRoutine(paths, driver, loaded)
    expect(driver.calls).toEqual(['open https://portal.example/home', 'click Notices', 'read'])
  })

  it('a run stamps its outcome without touching updated — a replay is not an edit', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-noedit'), { git: false })
    const saved = await addRoutine(paths, { name: 'Quiet', steps: [OPEN] })
    const before = (await readNote(paths, saved.id)).front.updated
    await runRoutine(paths, fakeDriver({}), saved)
    const after = await readNote(paths, saved.id)
    expect(after.front.routine?.lastOutcome).toBe('done')
    expect(after.front.updated).toBe(before)
  })

  it('removing a routine archives the note instead of deleting knowledge', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-archive'), { git: false })
    const saved = await addRoutine(paths, { name: 'Old ways', steps: [OPEN] })
    await removeRoutine(paths, saved.id)
    expect(await listRoutines(paths)).toEqual([])
    expect((await readNote(paths, saved.id)).front.status).toBe('archived')
  })

  it('routines saved by an older version migrate from the cache file on first read', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-migrate'), { git: false })
    const legacy = {
      routines: [
        {
          id: 'rt-legacy-1',
          name: 'Portal notices',
          steps: [OPEN, READ],
          createdAt: '2026-08-01T09:00:00.000Z',
          lastRunAt: '2026-08-19T09:00:00.000Z',
          lastOutcome: 'done',
          lastSuccessAt: '2026-08-19T09:00:00.000Z',
        },
      ],
    }
    await writeFile(join(paths.cache, 'routines.json'), JSON.stringify(legacy))
    const listed = await listRoutines(paths)
    expect(listed.map((r) => r.id)).toEqual(['rt-legacy-1'])
    expect(listed[0]!.name).toBe('Portal notices')
    expect(listed[0]!.steps).toEqual([OPEN, READ])
    expect(listed[0]!.lastSuccessAt).toBe('2026-08-19T09:00:00.000Z')
    await expect(readFile(join(paths.cache, 'routines.json'), 'utf8')).rejects.toThrow()
    expect((await readNote(paths, 'rt-legacy-1')).front.type).toBe('routine')
  })
})

describe('the submit gate', () => {
  const WRITER: RoutineStep[] = [OPEN, TYPE, CLICK]

  it('shows what was typed and posts only after the person approves', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-ok'), { git: false })
    const routine = await addRoutine(paths, { name: 'Daily log', steps: WRITER })
    const driver = fakeDriver({})
    const seen: { routine: string; filled: { label: string; text: string }[] }[] = []
    const result = await runRoutine(paths, driver, routine, {
      onSubmit: async (preview) => {
        seen.push(preview)
        return 'approve'
      },
    })
    expect(result.ok).toBe(true)
    expect(seen).toEqual([
      expect.objectContaining({ routine: 'Daily log', url: null, filled: [{ label: 'Entry', text: 'shipped the replayer' }] }),
    ])
    expect(driver.calls).toContain('click Submit')
  })

  it('a refusal stops the run before the click — nothing is posted', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-no'), { git: false })
    const routine = await addRoutine(paths, { name: 'Daily log', steps: WRITER })
    const driver = fakeDriver({})
    const result = await runRoutine(paths, driver, routine, { onSubmit: async () => 'cancel' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/nothing was posted/)
    expect(driver.calls).not.toContain('click Submit')
  })

  it('no way to ask means no posting — a silent host never submits', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-none'), { git: false })
    const routine = await addRoutine(paths, { name: 'Daily log', steps: WRITER })
    const driver = fakeDriver({})
    const result = await runRoutine(paths, driver, routine)
    expect(result.ok).toBe(false)
    expect(driver.calls).not.toContain('click Submit')
  })

  it('is asked once per run, not once per click', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-once'), { git: false })
    const routine = await addRoutine(paths, {
      name: 'Two clicks',
      steps: [OPEN, TYPE, CLICK, { kind: 'click', target: { text: 'Confirm' } }],
    })
    let asked = 0
    const result = await runRoutine(paths, fakeDriver({}), routine, {
      onSubmit: async () => {
        asked++
        return 'approve'
      },
    })
    expect(result.ok).toBe(true)
    expect(asked).toBe(1)
  })

  it('a refusal leaves no doubt behind — the next run is not warned about it', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-clean'), { git: false })
    const routine = await addRoutine(paths, { name: 'Daily log', steps: WRITER })
    await runRoutine(paths, fakeDriver({}), routine, { onSubmit: async () => 'cancel' })
    const saved = (await listRoutines(paths))[0]!
    expect(saved.pendingWrite).toBeUndefined()
    expect(await runRoutine(paths, fakeDriver({}), saved, { onSubmit: APPROVE })).toMatchObject({ ok: true })
  })

  it('a read-only routine never asks — it has nothing to post', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-read'), { git: false })
    const routine = await addRoutine(paths, { name: 'Notices', steps: [OPEN, READ] })
    let asked = 0
    const result = await runRoutine(paths, fakeDriver({}), routine, {
      onSubmit: async () => {
        asked++
        return 'approve'
      },
    })
    expect(result.ok).toBe(true)
    expect(asked).toBe(0)
  })
})

describe('slots — the blanks a procedure fills fresh', () => {
  const TEMPLATE: RoutineStep[] = [
    OPEN,
    { kind: 'type', target: { text: 'Title' }, text: 'Weekly report {{week}}' },
    { kind: 'type', target: { text: 'Body' }, text: '{{summary}}' },
    CLICK,
  ]

  it('names the blanks a procedure needs', () => {
    expect(routineSlots(TEMPLATE)).toEqual(['week', 'summary'])
    expect(routineSlots([OPEN, READ])).toEqual([])
  })

  it('fills them, and leaves an unanswered blank visible rather than empty', () => {
    const filled = fillSlots(TEMPLATE, { week: '34' })
    expect(filled[1]).toEqual({ kind: 'type', target: { text: 'Title' }, text: 'Weekly report 34' })
    expect(filled[2]).toEqual({ kind: 'type', target: { text: 'Body' }, text: '{{summary}}' })
  })

  it('a filled procedure types the filled values, and the gate shows them', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-slots-run'), { git: false })
    const saved = await addRoutine(paths, { name: 'Weekly', steps: TEMPLATE })
    const filled = { ...saved, steps: fillSlots(saved.steps, { week: '34', summary: 'shipped the replayer' }) }
    const driver = fakeDriver({})
    let preview: { label: string; text: string }[] = []
    const result = await runRoutine(paths, driver, filled, {
      onSubmit: async (p) => {
        preview = p.filled
        return 'approve'
      },
    })
    expect(result.ok).toBe(true)
    expect(driver.calls).toContain('type Title Weekly report 34')
    expect(preview).toEqual([
      { label: 'Title', text: 'Weekly report 34' },
      { label: 'Body', text: 'shipped the replayer' },
    ])
  })
})

describe('informational routine replay', () => {
  const NINE = (): Date => new Date('2026-08-20T09:00:00')

  it('types, submits with Enter, reads — and is neither submit-gated nor same-day blocked', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-search'), { git: false })
    const routine = await addRoutine(paths, { name: 'Seat check', steps: [OPEN, SEARCH, KEY, READ] })
    const driver = fakeDriver({ read: [{ url: 'https://rail.example/r', title: 'Results', text: '3 seats left' }] })
    const first = await runRoutine(paths, driver, routine, { now: NINE })
    expect(first.ok).toBe(true)
    expect(driver.calls).toEqual(['open https://example.com/notices', 'type From Seoul', 'key Enter', 'read'])

    const saved = (await listRoutines(paths))[0]!
    expect(saved.posts).toBe(false)
    const again = await runRoutine(paths, fakeDriver({ read: [{ url: 'https://rail.example/r', title: 'Results', text: '1 seat left' }] }), saved, { now: NINE })
    expect(again.blocked).toBeUndefined()
    expect(again.ok).toBe(true)
  })

  it('a routine that actually posts is marked a poster and asks before repeating', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-poster'), { git: false })
    const routine = await addRoutine(paths, { name: 'Post log', steps: [OPEN, TYPE, CLICK] })
    expect((await runRoutine(paths, fakeDriver({}), routine, { now: NINE, onSubmit: APPROVE })).ok).toBe(true)
    const saved = (await listRoutines(paths))[0]!
    expect(saved.posts).toBe(true)
    expect((await runRoutine(paths, fakeDriver({}), saved, { now: NINE, onSubmit: APPROVE })).blocked).toBe('already-ran-today')
  })

  it('typing without a posting submit does not mark the routine a poster', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-nopost'), { git: false })
    const routine = await addRoutine(paths, { name: 'Filtered check', steps: [OPEN, SEARCH, KEY, READ] })
    await runRoutine(paths, fakeDriver({}), routine, { now: NINE })
    expect((await listRoutines(paths))[0]!.posts).toBe(false)
  })

  it('preserves the rerun guard for older records without posting history', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-legacy-post'), { git: false })
    const routine = await addRoutine(paths, { name: 'Saved log', steps: [OPEN, TYPE, CLICK] })
    const note = await readNote(paths, routine.id)
    note.front.routine!.lastSuccessAt = NINE().toISOString()
    await writeNote(paths, note)
    const saved = (await listRoutines(paths))[0]!
    expect(saved.posts).toBeUndefined()
    expect(routineBlock(saved, NINE())).toBe('already-ran-today')
    expect(routineBlock({ ...saved, posts: false }, NINE())).toBeNull()
  })

  it('approval followed by a failed submit preserves uncertainty, not posting success', async () => {
    const paths = await initVault(await tmpVaultRoot('routine-submit-failure'), { git: false })
    const routine = await addRoutine(paths, { name: 'Failed log', steps: [OPEN, TYPE, CLICK] })
    const result = await runRoutine(paths, fakeDriver({ click: [{ ok: false, error: 'button unavailable' }] }), routine, { onSubmit: APPROVE })
    expect(result.ok).toBe(false)
    const saved = (await listRoutines(paths))[0]!
    expect(saved.posts).toBeUndefined()
    expect(saved.pendingWrite).toBeDefined()
  })
})
