import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compactView, resolveTarget, viewText, VIEW_CHARS, type DeskObservation, type DeskObservedControl } from '../src/desk-view.js'

const recorded = (name: string): { observation: DeskObservation; hash: string } => {
  const bytes = readFileSync(new URL(`fixtures/desk-view-${name}.json`, import.meta.url))
  return { observation: JSON.parse(bytes.toString()) as DeskObservation, hash: createHash('sha256').update(bytes).digest('hex') }
}
const mac = recorded('mac'), win = recorded('win')
const control = (index: number, over: Partial<DeskObservedControl> = {}): DeskObservedControl => ({ id: `c${index}`, type: 'Button', name: `Action number ${index}`, can: { set: false, press: true }, enabled: true, offscreen: false, focused: false, secret: false, ...over })

describe('compact desk view', () => {
  it('reads the recorded fixtures unchanged', () => {
    expect(mac.hash).toBe('370f1096095c79b7c4d8801f8ada3106d5a4b17313ff84ec41d5f1898bd6bf4d')
    expect(win.hash).toBe('3118d5c157a40497448f1eb313ccf8a777fd2f64f0e358f729b7a70ae024654b')
  })

  it('keeps only enabled, on-screen controls that can be set or pressed, focused first', () => {
    const view = compactView(win.observation, 'Desktop input fixture', ['Desktop input fixture', 'Notepad'])
    expect(view.controls.map(one => one.name)).toEqual(['Worker input', 'Password', 'Count click', 'Fixture option', 'Posted click target', 'Fixture item 0', 'Fixture item 1', 'Fixture item 2'])
    expect(view.open).toEqual(['Notepad'])
    expect(view.controls[0]).toMatchObject({ id: 'c2', role: 'Edit', can: 's', focused: true, value: 'draft for the team' })
    expect(view.more).toBe(0)
    expect(view.bare).toBe(false)
  })

  it('works the same on the macOS recording, which has no parent or order fields', () => {
    const view = compactView(mac.observation, 'Fixture', [])
    expect(view.controls.map(one => [one.id, one.role, one.can])).toEqual([['c2', 'AXTextField', 's'], ['c6', 'AXButton', 'p'], ['c7', 'AXButton', 'p']])
    expect(viewText(view).split('\n')[1]).toBe('c2 AXTextField "Fixture message" [s] ="owned fixture initial" [focused]')
  })

  it('never shows the value of a secret control', () => {
    const text = viewText(compactView(win.observation, 'Desktop input fixture', []))
    expect(text).toContain('c3 Edit "Password" [s]')
    expect(text).not.toContain('fixture-secret-never-export')
  })

  it('cuts names and values and stays inside its size for 600 controls', () => {
    const observation: DeskObservation = { title: 'Wide app', snapshot: 'a'.repeat(32), controls: Array.from({ length: 600 }, (_, index) => control(index + 1, index === 300 ? { focused: true, can: { set: true, press: false }, type: 'Edit', name: 'n'.repeat(90), value: 'v'.repeat(90) } : {})) }
    const view = compactView(observation, 'Wide app', [])
    expect(view.controls[0]).toMatchObject({ id: 'c301', name: `${'n'.repeat(59)}…`, value: `${'v'.repeat(39)}…` })
    expect(view.controls.length).toBeLessThanOrEqual(40)
    expect(view.more).toBe(600 - view.controls.length)
    expect(viewText(view).length).toBeLessThanOrEqual(VIEW_CHARS + 20)
  })

  it('is bare for a sparse tree or when nothing can be set or pressed', () => {
    expect(compactView({ ...win.observation, sparseTree: true }, 'x', []).bare).toBe(true)
    expect(compactView({ title: 'Canvas', snapshot: 'b'.repeat(32), controls: [control(1, { can: { set: false, press: false } })] }, 'Canvas', []).bare).toBe(true)
  })

  it('resolves a target to exactly one control, or says none or how many', () => {
    const view = compactView({ title: 'Twins', snapshot: 'c'.repeat(32), controls: [control(1, { name: 'Reply' }), control(2, { name: 'Reply' }), control(3, { name: 'Archive' })] }, 'Twins', [])
    expect(resolveTarget(view, { id: 'c3' })).toMatchObject({ control: { name: 'Archive' } })
    expect(resolveTarget(view, { name: 'Archive', role: 'button' })).toMatchObject({ control: { id: 'c3' } })
    expect(resolveTarget(view, { name: 'Reply', role: 'Button' })).toEqual({ miss: 'ambiguous', count: 2 })
    expect(resolveTarget(view, { name: 'Forward', role: 'Button' })).toEqual({ miss: 'none', count: 0 })
  })
})
