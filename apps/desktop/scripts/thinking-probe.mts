import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { claudeTiers } from '../src/main/engine-claude.js'
import { claudeEffort } from '../src/main/engine-claude-session.js'

interface Message { type?: string; event?: { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string } }; usage?: { output_tokens?: number; output_tokens_details?: { thinking_tokens?: number } } }
const runtime = process.argv[2]
if (!runtime) throw new Error('usage: thinking-probe.mts <runtime dir holding sdk/ and runtime/> [rounds] [variant,variant]')
const rounds = Number(process.argv[3] ?? 2)
const sdk = await import(pathToFileURL(join(runtime, 'sdk', 'sdk.mjs')).href) as { query(input: { prompt: string; options: Record<string, unknown> }): AsyncIterable<Message> }
const small = claudeTiers().small
const ask = '태양계 행성 여덟 개를 지름이 큰 순서로 표로 정리해줘. 이름 / 지름 / 위성 수 / 한 줄 특징 네 칸으로'
const system = '너는 한국어 메신저에서 일하는 친절한 동료다. 해요체로 짧게 답한다.'
const off = { thinking: { type: 'disabled' } }
const variants: Record<string, { options?: Record<string, unknown>; env?: Record<string, string> }> = {
  shipped: { options: claudeEffort(small.effort) },
  default: {},
  'thinking-disabled': { options: off },
  'effort-low': { options: { effort: 'low' } },
  'disabled+effort-low': { options: { ...off, effort: 'low' } },
  'env-no-adaptive': { env: { CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' } },
  'env-no-adaptive+disabled': { options: off, env: { CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' } },
  'env-no-thinking+no-adaptive': { env: { CLAUDE_CODE_DISABLE_THINKING: '1', CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' } },
  'body-disabled': { env: { CLAUDE_CODE_EXTRA_BODY: JSON.stringify(off) } },
  'disabled+body-disabled': { options: off, env: { CLAUDE_CODE_EXTRA_BODY: JSON.stringify(off) } },
  'body-disabled+no-edits': { env: { CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ ...off, context_management: { edits: [] } }) } },
  'body-disabled+no-edits+effort-low': { options: { effort: 'low' }, env: { CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ ...off, context_management: { edits: [] } }) } },
}
const only = process.argv[4]?.split(',')
const env = { ...process.env }
for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CONFIG_DIR']) delete env[key]

for (const [name, { options = {}, env: extra = {} }] of Object.entries(variants)) if (!only || only.includes(name)) for (let round = 0; round < rounds; round++) {
  const started = performance.now()
  let firstTextMs: number | null = null, thinkingBlockMs: number | null = null, usage: Message['usage']
  try {
    for await (const message of sdk.query({ prompt: ask, options: { cwd: mkdtempSync(join(tmpdir(), 'probe-')), env: { ...env, ...extra }, pathToClaudeCodeExecutable: join(runtime, 'runtime', process.platform === 'win32' ? 'claude.exe' : 'claude'), systemPrompt: system, tools: [], permissionMode: 'dontAsk', includePartialMessages: true, maxTurns: 1, persistSession: false, settingSources: [], model: small.model, ...options } })) {
      if (message.type === 'stream_event') {
        const event = message.event
        if (event?.type === 'content_block_start' && event.content_block?.type === 'thinking') thinkingBlockMs ??= Math.round(performance.now() - started)
        if (event?.delta?.type === 'text_delta' && event.delta.text) firstTextMs ??= Math.round(performance.now() - started)
      }
      if (message.type === 'result') usage = message.usage
    }
    console.log(JSON.stringify({ name, round, thinkingBlockMs, firstTextMs, doneMs: Math.round(performance.now() - started), outputTokens: usage?.output_tokens, thinkingTokens: usage?.output_tokens_details?.thinking_tokens ?? 0 }))
  } catch (error) { console.log(JSON.stringify({ name, round, error: String(error).slice(0, 300) })) }
}
