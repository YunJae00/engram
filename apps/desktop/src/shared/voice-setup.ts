import type { PermissionCardDto, SpeechState } from './types.js'

export type SetupPermission = PermissionCardDto['permission']
export type SetupItem =
  | { kind: 'signIn' }
  | { kind: 'helper' }
  | { kind: 'oldSystem' }
  | { kind: 'permission'; name: SetupPermission }
  | { kind: 'speech'; percent: number | null }

export interface SetupFacts {
  mac: boolean
  ai: boolean
  helper: boolean
  systemMajor: number
  speech: SpeechState
  fetched: number | null
  off: readonly SetupPermission[]
}

export const VOICE_SYSTEM = 26
const APP_PERMISSIONS: readonly SetupPermission[] = ['accessibility', 'screenRecording', 'inputMonitoring']

export function setupMissing(facts: SetupFacts): SetupItem[] {
  const items: SetupItem[] = []
  if (!facts.ai) items.push({ kind: 'signIn' })
  if (!facts.helper) return [...items, { kind: 'helper' }]
  if (facts.speech === 'unavailable') { if (facts.mac && facts.systemMajor < VOICE_SYSTEM) items.push({ kind: 'oldSystem' }) }
  else {
    if (facts.off.includes('microphone')) items.push({ kind: 'permission', name: 'microphone' })
    if (facts.speech === 'download' || facts.fetched !== null) items.push({ kind: 'speech', percent: facts.fetched })
  }
  if (facts.mac) for (const name of APP_PERMISSIONS) if (facts.off.includes(name)) items.push({ kind: 'permission', name })
  return items
}
