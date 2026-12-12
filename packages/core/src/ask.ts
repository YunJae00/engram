import { BOT_NAME_CHARS } from './bot-fields.js'
import { normalizeProse } from './prose.js'

export interface Ask {
  question: string
  options: string[]
}

export const DECISION_BUTTON_LIMIT = 4

export function cleanOptions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const kept: string[] = []
  for (const one of raw) {
    if (typeof one !== 'string') continue
    const label = one.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')
    if (!label || [...label].length > BOT_NAME_CHARS) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(label)
  }
  return kept
}

export function presentAsk(question: string, candidates: unknown): Ask {
  const options = cleanOptions(candidates)
  const remaining = options.slice(DECISION_BUTTON_LIMIT)
  return {
    question: remaining.length ? `${question}\n\n${remaining.map(option => `- ${option}`).join('\n')}` : question,
    options: options.slice(0, DECISION_BUTTON_LIMIT),
  }
}

export const openAsk = (turn?: { role: string; options?: readonly string[]; question?: boolean; error?: boolean; progress?: boolean; streaming?: boolean }): boolean =>
  turn?.role === 'assistant' && !turn.streaming && !turn.error && !turn.progress && (!!turn.question || !!turn.options?.length)

const ASK_HEAD = 'ASK: '
const OPTIONS_HEAD = 'OPTIONS: '

export function formatAsk(question: string, options: string[]): string {
  return `${ASK_HEAD}${JSON.stringify(presentAsk(normalizeProse(question.trim()), options))}`
}

export function parseAsk(observation: string): Ask | null {
  if (!observation.startsWith(ASK_HEAD)) return null
  const body = observation.slice(ASK_HEAD.length)
  if (body.startsWith('{')) {
    try {
      const parsed = JSON.parse(body) as Partial<Ask>
      if (typeof parsed.question === 'string') return parsed.question.trim() ? presentAsk(normalizeProse(parsed.question.trim()), parsed.options) : null
    } catch {}
  }
  const split = body.lastIndexOf(`\n${OPTIONS_HEAD}`)
  const question = normalizeProse((split < 0 ? body : body.slice(0, split)).trim())
  if (!question) return null
  const line = split < 0 ? undefined : body.slice(split + 1)
  let options: string[] = []
  if (line) {
    try {
      options = cleanOptions(JSON.parse(line.slice(OPTIONS_HEAD.length)))
    } catch {
      options = []
    }
  }
  return presentAsk(question, options)
}
