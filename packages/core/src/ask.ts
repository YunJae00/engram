export interface Ask {
  question: string
  options: string[]
}

export interface AskRecord extends Ask {
  answer?: { text: string; source: 'picked' | 'typed' }
}

export const DECISION_BUTTON_LIMIT = 4

export function normalizeAskOptions(raw: unknown): { options: string[]; remaining: string[] } {
  const all = Array.isArray(raw) ? [...new Set(raw.filter((one): one is string => typeof one === 'string').map(one => one.trim()).filter(Boolean))] : []
  return { options: all.slice(0, DECISION_BUTTON_LIMIT), remaining: all.slice(DECISION_BUTTON_LIMIT) }
}

export const cleanOptions = (raw: unknown): string[] => normalizeAskOptions(raw).options

export function presentAsk(question: string, candidates: unknown): Ask {
  const { options, remaining } = normalizeAskOptions(candidates)
  return { question, options: [...options, ...remaining] }
}

export function recordedAsk(turns: readonly { role: string; text: string; options?: readonly string[]; question?: boolean; askAnswer?: 'picked' | 'typed'; aside?: boolean }[], at: number): AskRecord | undefined {
  const ask = turns[at]
  if (!ask || ask.role !== 'assistant' || !ask.question && !ask.options?.length) return undefined
  const reply = turns.slice(at + 1).find(turn => !turn.aside)
  return { question: ask.text, options: [...ask.options ?? []], ...(reply?.role === 'user' && reply.askAnswer ? { answer: { text: reply.text, source: reply.askAnswer } } : {}) }
}

export const openAsk = (turn?: { role: string; options?: readonly string[]; question?: boolean; error?: boolean; progress?: boolean; streaming?: boolean }): boolean =>
  turn?.role === 'assistant' && !turn.streaming && !turn.error && !turn.progress && (!!turn.question || !!turn.options?.length)

const ASK_HEAD = 'ASK: '
const OPTIONS_HEAD = 'OPTIONS: '

export function formatAsk(question: string, options: string[]): string {
  return `${ASK_HEAD}${JSON.stringify(presentAsk(question, options))}`
}

export function parseAsk(observation: string): Ask | null {
  if (!observation.startsWith(ASK_HEAD)) return null
  const body = observation.slice(ASK_HEAD.length)
  if (body.startsWith('{')) {
    try {
      const parsed = JSON.parse(body) as Partial<Ask>
      if (typeof parsed.question === 'string') return parsed.question.trim() ? presentAsk(parsed.question, parsed.options) : null
    } catch {}
  }
  const split = body.lastIndexOf(`\n${OPTIONS_HEAD}`)
  const question = split < 0 ? body : body.slice(0, split)
  if (!question.trim()) return null
  const line = split < 0 ? undefined : body.slice(split + 1)
  let options: string[] = []
  if (line) {
    try {
      options = JSON.parse(line.slice(OPTIONS_HEAD.length)) as string[]
    } catch {
      options = []
    }
  }
  return presentAsk(question, options)
}
