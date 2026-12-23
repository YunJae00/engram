import { UTILITY_BASE, type EngineEvent, type ReasoningEffort } from 'core'
import type { BrainConnectionProvider } from '../shared/types.js'
import { providerErrorKind } from './usage-limit.js'

export interface DirectCall {
  provider: BrainConnectionProvider
  connection: { baseUrl: string; key: string }
  model: string
  effort: ReasoningEffort
  prompt: string
  schema: object
  signal: AbortSignal
}

type Reply = {
  stop_reason?: string; content?: { type: string; text?: string }[]
  status?: string; output?: { content?: { type: string; text?: string }[] }[]
  error?: { message?: string; code?: unknown; type?: unknown }
}

const CLAUDE_MAX_TOKENS = 16_000
const CACHE_KEY = 'engram-utility'

export function connectionRequest(provider: BrainConnectionProvider, connection: { baseUrl: string; key: string }): { url: string; headers: Record<string, string> } {
  const url = `${connection.baseUrl}${provider === 'claude' ? '/v1/messages' : '/responses'}`
  const headers: Record<string, string> = provider === 'claude' ? { 'x-api-key': connection.key, authorization: `Bearer ${connection.key}`, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${connection.key}` }
  return { url, headers: { ...headers, 'content-type': 'application/json' } }
}

const CLAUDE_REFUSED = new Set(['minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems'])
const SCHEMA_MAPS = new Set(['properties', '$defs', 'definitions'])
const SCHEMA_VALUES = new Set(['enum', 'const', 'default', 'examples', 'required'])

export function claudeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(claudeSchema)
  if (schema === null || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (CLAUDE_REFUSED.has(key) || (key === 'minItems' && Number(value) > 1)) continue
    out[key === 'oneOf' ? 'anyOf' : key] = SCHEMA_VALUES.has(key) ? value
      : SCHEMA_MAPS.has(key) && value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, claudeSchema(sub)]))
      : claudeSchema(value)
  }
  if (out['type'] === 'object' || 'properties' in out) out['additionalProperties'] = false
  return out
}

function directBody(call: Omit<DirectCall, 'connection' | 'signal'>): object {
  if (call.provider === 'claude') {
    const thinkingOff = call.effort === 'none'
    return {
      model: call.model, max_tokens: CLAUDE_MAX_TOKENS,
      system: [{ type: 'text', text: UTILITY_BASE, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: call.prompt }],
      output_config: { format: { type: 'json_schema', schema: claudeSchema(call.schema) }, ...(thinkingOff ? {} : { effort: call.effort }) },
      ...(thinkingOff ? { thinking: { type: 'disabled' } } : {}),
    }
  }
  return {
    model: call.model, instructions: UTILITY_BASE, input: call.prompt, store: false, prompt_cache_key: CACHE_KEY,
    reasoning: { effort: call.effort },
    text: { format: { type: 'json_schema', name: 'answer', schema: call.schema, strict: true } },
  }
}

function hideKey(text: string, key: string): string {
  return [key.trim(), encodeURIComponent(key.trim())].filter(Boolean).reduce((out, secret) => out.split(secret).join('[hidden]'), text)
}

export async function* directRun(call: DirectCall, fetchImpl: typeof fetch): AsyncIterable<EngineEvent> {
  const { url, headers } = connectionRequest(call.provider, call.connection)
  const response = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(directBody(call)), redirect: 'error', signal: call.signal })
  const reply = await response.json().catch(() => ({})) as Reply
  if (!response.ok) {
    const said = hideKey(reply.error?.message || `HTTP ${response.status}`, call.connection.key)
    yield { type: 'error', message: said, kind: providerErrorKind({ status: response.status, code: reply.error?.code ?? reply.error?.type, said }) }
    return
  }
  const parts = call.provider === 'claude' ? reply.content ?? [] : (reply.output ?? []).flatMap(item => item.content ?? [])
  const finished = call.provider === 'claude' ? reply.stop_reason === 'end_turn' : reply.status === 'completed'
  if (!finished) {
    yield { type: 'error', message: hideKey(`answer ended as ${reply.stop_reason ?? reply.status ?? 'unknown'}`, call.connection.key), kind: 'unknown' }
    return
  }
  yield { type: 'result', text: parts.filter(part => part.type === (call.provider === 'claude' ? 'text' : 'output_text')).map(part => part.text ?? '').join('') }
}
