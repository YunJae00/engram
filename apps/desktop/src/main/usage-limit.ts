import { classifyEngineError, parseRetryAfterMs, type EngineErrorKind } from 'core'

export function claudeRetryAfterMs(text: string, now = Date.now()): number | undefined {
  const generic = parseRetryAfterMs(text, now)
  if (generic && generic > 0) return generic
  const epoch = /limit reached\s*\|\s*(\d{10})\b/i.exec(text)?.[1]
  if (epoch && Number(epoch) * 1000 > now) return Number(epoch) * 1000 - now
  const clock = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text)
  if (!clock) return undefined
  const at = new Date(now)
  at.setHours((Number(clock[1]) % 12) + (clock[3]!.toLowerCase() === 'pm' ? 12 : 0), Number(clock[2] ?? 0), 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.getTime() - now
}

export function usageLimitMessage(korean: boolean, until?: number, now = Date.now()): string {
  const at = until && until > now ? new Date(until) : undefined
  if (korean) {
    if (!at) return 'AI 사용 한도에 도달했어요. 잠시 후에 다시 이어서 할 수 있어요.'
    const h = at.getHours(), m = at.getMinutes()
    const clock = `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}시${m ? ` ${m}분` : ''}`
    return `AI 사용 한도에 도달했어요. ${clock}쯤 다시 이어서 할 수 있어요.`
  }
  if (!at) return 'AI usage limit reached. I can pick this up again in a while.'
  const clock = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: at.getMinutes() ? '2-digit' : undefined })
  return `AI usage limit reached. I can pick this up again around ${clock}.`
}

export function signInMessage(korean: boolean): string {
  return korean ? 'AI가 아직 연결되지 않았어요. 설정에서 AI에 로그인하면 바로 이어서 할게요.' : 'No AI is connected yet. Sign in to an AI in Settings and I will pick this up right away.'
}

export function threadKorean(message: string, history: { text: string }[]): boolean {
  if (/[가-힣]/.test(message)) return true
  if (/[A-Za-z]/.test(message)) return false
  return history.slice(-6).some(turn => /[가-힣]/.test(turn.text))
}

export function cloudErrorKind(message: string): EngineErrorKind {
  if (/not logged in|not authenticated|log ?in|sign ?in|invalid api key|unauthorized|\b40[13]\b/i.test(message)) return 'auth'
  if (/rate limit|too many requests|\b429\b|quota|usage limit|(?:insufficient|exhausted|not enough|out of) credits?/i.test(message)) return 'quota'
  return classifyEngineError(message)
}

const CODE_KIND: Record<string, EngineErrorKind> = { authentication_failed: 'auth', unauthorized: 'auth', billing_error: 'quota', rate_limit: 'quota', usagelimitexceeded: 'quota', usage_limit_exceeded: 'quota', insufficient_quota: 'quota', server_error: 'outage', serveroverloaded: 'outage', internalservererror: 'outage' }
const statusKind = (status: unknown): EngineErrorKind | undefined => typeof status !== 'number' ? undefined : status === 401 || status === 403 ? 'auth' : status === 402 || status === 429 ? 'quota' : status >= 500 ? 'outage' : undefined
export function providerErrorKind(error: { status?: unknown; code?: unknown; said?: string }): EngineErrorKind {
  const code = error.code && typeof error.code === 'object' ? Object.values(error.code)[0] : error.code
  return statusKind(error.status) ?? statusKind((code as { httpStatusCode?: unknown } | undefined)?.httpStatusCode) ?? (typeof code === 'string' ? CODE_KIND[code.toLowerCase()] : undefined) ?? (error.said === undefined ? 'unknown' : cloudErrorKind(error.said))
}
