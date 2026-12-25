import { expect, it, vi } from 'vitest'
import { connectionConfirmed, connectionLabel, visibleLoginMessage } from '../src/renderer/src/lib/connectionStatus.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { connectionProbe } from '../src/main/connection-probe.js'

it('distinguishes signed out, unknown, expired and quota-limited accounts', () => {
  const connected = { installed: true, loggedIn: true, conclusive: true }
  expect(connectionConfirmed(connected)).toBe(true)
  expect(connectionLabel(connected, 'codex')).toBe('Connected')
  expect(connectionLabel(undefined, 'codex')).toBe('Checking connection…')
  expect(connectionConfirmed({ ...connected, conclusive: false })).toBe(false)
  expect(connectionLabel({ ...connected, conclusive: false }, 'codex')).toBe('Connection not verified')
  expect(connectionLabel({ ...connected, loggedIn: false }, 'codex')).toBe('Not connected')
  expect(connectionLabel({ ...connected, healthy: false, healthReason: 'quota' }, 'codex')).toBe('Request limited · Retry check')
  expect(connectionConfirmed({ ...connected, healthy: false, healthReason: 'auth' })).toBe(false)
  expect(connectionLabel({ ...connected, healthy: false, healthReason: 'auth' }, 'codex')).toBe('Reconnect required')
  expect(connectionLabel({ ...connected, conclusive: false, healthy: false, healthReason: 'auth' }, 'codex')).toBe('Reconnect required')
  expect(connectionLabel({ ...connected, installed: false, healthy: false, healthReason: 'auth' }, 'claude')).toBe('Not installed')
  expect(visibleLoginMessage(true, 'fault:onboard.signInUnfinished')).toBeUndefined()
  expect(visibleLoginMessage(false, 'fault:onboard.signInUnfinished')).toBe('Sign-in did not finish. Please try again.')
  expect(visibleLoginMessage(false, 'Error invoking remote method \'engine:connect\': Error: spawn claude ENOENT')).toBe('Something went wrong and this did not finish. Try again in a moment.')
})

it('ends a hung connection check as unknown, not signed out or connected', async () => {
  vi.useFakeTimers()
  try {
    const checking = connectionProbe(() => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await checking).toEqual({ installed: true, loggedIn: false, conclusive: false })
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('keeps provider evidence and handles probe failures without inventing a logout', async () => {
  expect(await connectionProbe(async () => ({ installed: true, loggedIn: true, conclusive: true }))).toEqual({ installed: true, loggedIn: true, conclusive: true })
  expect(await connectionProbe(async () => { throw new Error('runtime busy') })).toEqual({ installed: true, loggedIn: false, conclusive: false })
})

vi.mock('../src/renderer/src/api.js', () => ({ api: {} }))
const { FirstSetup } = await import('../src/renderer/src/components/FirstSetup.js')

it('shows the filing retry line only while a first filing is waiting to try again', () => {
  const render = (phase: 'filing' | 'retrying' | 'done') => renderToStaticMarkup(createElement(FirstSetup, { status: { waiting: true, phase, done: 1, total: 4, startedAt: 0 } }))
  expect(render('filing')).not.toContain('data-testid="first-setup-retrying"')
  expect(render('done')).not.toContain('data-testid="first-setup-retrying"')
  expect(render('retrying')).toContain('data-testid="first-setup-retrying"')
})
