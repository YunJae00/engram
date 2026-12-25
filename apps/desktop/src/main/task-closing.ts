import { readBotTranscript, roomLanguage, type HelperName, type VaultPaths } from 'core'
import { tIn } from '../renderer/src/i18n.js'

export type ClosingLang = 'en' | 'ko'
type Turn = { role: string; text: string }

export const ENDED_LOG = 'The turn ended without an answer.'
export const taskLimitMessage = (korean: boolean): string => korean ? '이번 일은 여기까지 할 수 있어요. 못 끝낸 부분은 이어서 해볼게요.' : 'This task reached its limit. I can continue the unfinished part later.'
export const isKorean = (text = ''): boolean => /[가-힣]/.test(text)

export const spokenIn = (history: readonly { role: string; text: string }[], message = ''): string => roomLanguage([...history.filter(one => one.role === 'user').map(one => one.text), message])

export const helperIn = (language: string): HelperName => n => tIn(language === 'Korean' ? 'ko' : 'en', 'sent.helper', { n })

export async function askedIn(paths: VaultPaths, job: { room?: string | undefined; botId: string; goal: string }): Promise<string> {
  return spokenIn((await readBotTranscript(paths, job.room ?? job.botId)).filter(one => !one.sent && !one.card && !one.inbox)) || roomLanguage([job.goal])
}

export function closingLang(transcript: readonly Turn[], goal: string): ClosingLang {
  const asked = [...transcript].reverse().find(turn => turn.role === 'user')?.text
  return isKorean(asked ?? goal) ? 'ko' : 'en'
}
