export type EngineErrorKind = 'auth' | 'quota' | 'outage' | 'network' | 'timeout' | 'crash' | 'unknown'

export function engineFailureKind(error: unknown): EngineErrorKind {
  if (!error || typeof error !== 'object') return 'unknown'
  const record = error as { kind?: unknown; status?: unknown; statusCode?: unknown; code?: unknown }
  if (record.kind === 'auth' || record.kind === 'quota' || record.kind === 'outage' || record.kind === 'network' || record.kind === 'timeout' || record.kind === 'crash') return record.kind
  const status = record.status ?? record.statusCode
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'quota'
  if (status === 500 || status === 502 || status === 503 || status === 504) return 'outage'
  if (record.code === 'ETIMEDOUT') return 'timeout'
  if (record.code === 'ENOTFOUND' || record.code === 'EAI_AGAIN' || record.code === 'ECONNREFUSED' || record.code === 'ECONNRESET') return 'network'
  return 'unknown'
}
