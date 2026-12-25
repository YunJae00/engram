import type { EngineErrorKind } from './engine/classify.js'

export const PART_CAUSES = ['page-tool', 'sign-in', 'usage-limit', 'offline', 'timed-out', 'stopped', 'other'] as const
export type PartCause = typeof PART_CAUSES[number]
const KIND_CAUSE: Partial<Record<EngineErrorKind, PartCause>> = { auth: 'sign-in', quota: 'usage-limit', rate: 'usage-limit', network: 'offline', timeout: 'timed-out' }
export const causeOfKind = (kind: EngineErrorKind): PartCause => KIND_CAUSE[kind] ?? 'other'
