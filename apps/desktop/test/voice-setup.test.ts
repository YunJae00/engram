import { expect, it } from 'vitest'
import { setupMissing, type SetupFacts, type SetupItem, type SetupPermission } from '../src/shared/voice-setup.js'

const PERMISSIONS: readonly SetupPermission[] = ['microphone', 'accessibility', 'screenRecording', 'inputMonitoring']
const ORDER = ['signIn', 'helper', 'oldSystem', 'permission:microphone', 'speech', 'permission:accessibility', 'permission:screenRecording', 'permission:inputMonitoring']
const key = (item: SetupItem): string => item.kind === 'permission' ? `permission:${item.name}` : item.kind

function* everyFact(): Generator<SetupFacts> {
  for (const mac of [true, false]) for (const ai of [true, false]) for (const helper of [true, false]) for (const systemMajor of [15, 26])
    for (const speech of ['ready', 'download', 'unavailable'] as const) for (const fetched of [null, 40]) for (let mask = 0; mask < 16; mask++)
      yield { mac, ai, helper, systemMajor, speech, fetched, off: PERMISSIONS.filter((_name, index) => mask & (1 << index)) }
}

it('what is missing comes in one fixed order for every combination of facts, on both systems', () => {
  let seen = 0
  for (const facts of everyFact()) {
    const items = setupMissing(facts), keys = items.map(key)
    seen++
    expect(keys, JSON.stringify(facts)).toEqual([...keys].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)))
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys.includes('signIn')).toBe(!facts.ai)
    expect(keys.includes('helper')).toBe(!facts.helper)
    expect(keys.includes('oldSystem')).toBe(facts.helper && facts.mac && facts.speech === 'unavailable' && facts.systemMajor < 26)
    expect(keys.includes('permission:microphone')).toBe(facts.helper && facts.speech !== 'unavailable' && facts.off.includes('microphone'))
    expect(keys.includes('speech')).toBe(facts.helper && facts.speech !== 'unavailable' && (facts.speech === 'download' || facts.fetched !== null))
    for (const name of ['accessibility', 'screenRecording', 'inputMonitoring'] as const) expect(keys.includes(`permission:${name}`)).toBe(facts.helper && facts.mac && facts.off.includes(name))
    if (!facts.mac) expect(keys.filter(one => one !== 'signIn' && one !== 'helper' && one !== 'speech' && one !== 'permission:microphone')).toEqual([])
  }
  expect(seen).toBe(2 * 2 * 2 * 2 * 3 * 2 * 16)
})

it('a computer with everything in place misses nothing, and a fresh one is walked through sign-in, the microphone, the download and the app permissions in that order', () => {
  const ready: SetupFacts = { mac: true, ai: true, helper: true, systemMajor: 26, speech: 'ready', fetched: null, off: [] }
  expect(setupMissing(ready)).toEqual([])
  expect(setupMissing({ ...ready, mac: false })).toEqual([])
  expect(setupMissing({ ...ready, ai: false, speech: 'download', off: ['screenRecording', 'microphone', 'accessibility'] })).toEqual([
    { kind: 'signIn' }, { kind: 'permission', name: 'microphone' }, { kind: 'speech', percent: null }, { kind: 'permission', name: 'accessibility' }, { kind: 'permission', name: 'screenRecording' },
  ])
  expect(setupMissing({ ...ready, speech: 'download', fetched: 40 })).toEqual([{ kind: 'speech', percent: 40 }])
  expect(setupMissing({ ...ready, systemMajor: 15, speech: 'unavailable', off: ['microphone'] })).toEqual([{ kind: 'oldSystem' }])
  expect(setupMissing({ ...ready, helper: false, speech: 'unavailable', off: ['accessibility'] })).toEqual([{ kind: 'helper' }])
})
