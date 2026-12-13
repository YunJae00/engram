import { engineFailureKind } from 'core'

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

export function cloudErrorKind(error: unknown): ReturnType<typeof engineFailureKind> {
  return engineFailureKind(error)
}
