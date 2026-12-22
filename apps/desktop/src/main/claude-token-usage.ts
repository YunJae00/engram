import { chargedTokens, isTokenCount as valid } from 'core'
import { flog } from './flog.js'

type Data = Record<string, unknown>
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {}
const inputFields = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const
const fields = [...inputFields, 'output_tokens'] as const
const modelFields = ['inputTokens', 'cacheCreationInputTokens', 'cacheReadInputTokens', 'outputTokens'] as const
const charged = (usage: Data, [fresh, written, read, output]: typeof fields | typeof modelFields): number | undefined => {
  const counts = [fresh, written, read, output].map(field => usage[field] ?? 0)
  return counts.every(valid) ? chargedTokens(counts.reduce((sum, count) => sum + count, 0), usage[read]) : undefined
}

export function claudeTokenUsage(onReported?: (message: unknown, freshDelta: number) => void): (message: unknown) => number {
  const messages = new Map<string, Record<string, number>>()
  const streams = new Map<string, string>()
  let reported = 0, turnReported = 0, firstLogged = false
  return raw => {
    const message = object(raw), event = object(message['event'])
    const parent = typeof message['parent_tool_use_id'] === 'string' ? message['parent_tool_use_id'] : ''
    let delta = 0
    if (message['type'] === 'result') {
      const models = Object.values(object(message['modelUsage']))
      const total = models.length ? models.reduce<number>((sum, model) => sum + (charged(object(model), modelFields) ?? NaN), 0) : charged(object(message['usage']), fields)
      if (valid(total)) delta = Math.max(0, total - (models.length ? reported : turnReported))
      messages.clear()
      streams.clear()
      turnReported = 0
    } else {
      const body = object(message['type'] === 'assistant' ? message['message'] : event['message'])
      let id = typeof body['id'] === 'string' ? JSON.stringify([parent, body['id']]) : undefined
      if (message['type'] === 'stream_event' && event['type'] === 'message_start' && id) streams.set(parent, id)
      if (message['type'] === 'stream_event' && event['type'] === 'message_delta') id = streams.get(parent)
      if (!id) return 0
      const usage = object(event['type'] === 'message_delta' ? event['usage'] : body['usage'])
      if (!firstLogged && !parent && valid(usage['input_tokens'])) {
        firstLogged = true
        flog('session-tools', JSON.stringify({ engine: 'claude', firstCallInput: inputFields.reduce((sum, field) => sum + (valid(usage[field]) ? usage[field] : 0), 0) }))
      }
      const before = messages.get(id) ?? {}, now = { ...before }
      for (const field of fields) {
        const value = usage[field]
        if (valid(value) && value > (now[field] ?? 0)) now[field] = value
      }
      delta = (charged(now, fields) ?? NaN) - (charged(before, fields) ?? NaN)
      if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(reported + delta)) return 0
      messages.set(id, now)
      turnReported += delta
    }
    if (!Number.isSafeInteger(reported + delta)) return 0
    reported += delta
    if (delta) onReported?.(raw, delta)
    return delta
  }
}
