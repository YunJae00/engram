import { withModelCallContext } from './model-call-metrics.js'
import type { Engine, EngineCwd } from 'core'
import { messageWords } from 'core/src/attached-names'
import type { ChatRequestDto } from '../shared/types.js'
import type { TaskTurn } from './task-runner.js'

const TITLE_CHARS = 40
const TITLE_BUDGET_MS = 60_000

export const TITLE_SCHEMA = { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string', maxLength: 80 } } }

export const titleWords = (request: Pick<ChatRequestDto, 'message' | 'attachments'>, turn?: Pick<TaskTurn, 'peer' | 'quiet' | 'room'>): string | undefined =>
  turn?.peer ? turn.peer.part.brief : turn?.quiet || turn?.room ? undefined : messageWords(request.message, request.attachments)

export function tidyTitle(raw: string): string | null {
  let title: unknown
  try { title = (JSON.parse(raw) as { title?: unknown }).title } catch { return null }
  if (typeof title !== 'string' || title.includes('\n')) return null
  const clean = title.replace(/^["'“”‘’`#*\-\s]+/, '').replace(/["'“”‘’`.。*\s]+$/, '').trim()
  if (!clean || Array.from(clean).length > TITLE_CHARS) return null
  return clean
}

export const titlePrompt = (message: string, answer: string): string => [
  'Name this conversation: at most four words, in the language the message is written in, saying what it is about. No quotes, no full stop.',
  '',
  `Message: ${message.slice(0, 600)}`,
  `Answer: ${answer.slice(0, 600)}`,
].join('\n')

export async function titleFor(engine: Engine, workdir: EngineCwd, message: string, answer: string): Promise<string | null> {
  return withModelCallContext({ channel: 'background', purpose: 'bot-title' }, async () => {
    const prompt = titlePrompt(message, answer)
    let streamed = ''
    let final: string | null = null
    try {
      for await (const event of engine.run({ prompt, jsonSchema: TITLE_SCHEMA, workdir, effort: 'low', timeoutMs: TITLE_BUDGET_MS })) {
        if (event.type === 'token') streamed += event.text
        else if (event.type === 'result') final = event.text
        else if (event.type === 'error') return null
      }
    } catch {
      return null
    }
    return tidyTitle(final ?? streamed)
  })
}
