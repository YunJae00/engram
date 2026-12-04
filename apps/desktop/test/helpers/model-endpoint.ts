import http from 'node:http'
import type { AddressInfo } from 'node:net'

export type Wire = 'anthropic' | 'openai'
export interface Reply { calls?: { name: string; args?: Record<string, unknown> }[]; text?: string; input?: number | null; usageAfterMs?: number }
export interface Endpoint { url: string; bodies: Record<string, unknown>[]; marks: [number, string][]; mark(what: string): void; close(): Promise<void> }

const started = performance.now()

export async function modelEndpoint(wire: Wire, script: (index: number, body: Record<string, unknown>) => Reply): Promise<Endpoint> {
  const bodies: Record<string, unknown>[] = [], marks: [number, string][] = []
  const mark = (what: string): void => { marks.push([Math.round(performance.now() - started), what]) }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>
    const send = (event: Record<string, unknown>): void => { res.write(`event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`) }
    if (wire === 'anthropic' && (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens') || !body['stream'] || !Array.isArray(body['tools']) || !body['tools'].length)) {
      res.writeHead(200, { 'content-type': req.url?.includes('count_tokens') ? 'application/json' : 'text/event-stream' })
      if (req.url?.includes('count_tokens') || !body['stream']) { res.end('{"input_tokens":1}'); return }
      send({ type: 'message_start', message: { id: 'side', type: 'message', role: 'assistant', model: body['model'], content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })
      send({ type: 'content_block_stop', index: 0 })
      send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
      send({ type: 'message_stop' })
      res.end()
      return
    }
    if (wire === 'openai' && !req.url?.includes('responses')) { res.writeHead(404); res.end(); return }
    const index = bodies.length
    bodies.push(body)
    mark(`model-request ${index + 1}`)
    const reply = script(index, body)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const wait = (ms: number | undefined): Promise<void> => ms ? new Promise(go => setTimeout(go, ms)) : Promise.resolve()
    if (wire === 'anthropic') {
      const tools = (body['tools'] as { name: string }[]).map(tool => tool.name)
      const usage = reply.input === null || reply.input === undefined ? {} : { input_tokens: reply.input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
      send({ type: 'message_start', message: { id: `msg_${index}`, type: 'message', role: 'assistant', model: body['model'], content: [], stop_reason: null, usage: { output_tokens: 1, ...usage } } })
      mark('model-sent-usage')
      let at = 0
      for (const call of reply.calls ?? []) {
        const name = tools.find(tool => tool === call.name || tool.endsWith(`__${call.name}`)) ?? call.name
        send({ type: 'content_block_start', index: at, content_block: { type: 'tool_use', id: `toolu_${index}_${at}`, name, input: {} } })
        send({ type: 'content_block_delta', index: at, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.args ?? {}) } })
        send({ type: 'content_block_stop', index: at })
        at++
      }
      if (reply.text !== undefined) {
        send({ type: 'content_block_start', index: at, content_block: { type: 'text', text: '' } })
        send({ type: 'content_block_delta', index: at, delta: { type: 'text_delta', text: reply.text } })
        send({ type: 'content_block_stop', index: at })
      }
      mark('model-sent-calls')
      send({ type: 'message_delta', delta: { stop_reason: reply.calls?.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } })
      send({ type: 'message_stop' })
      res.end()
      return
    }
    const id = `resp_${index}`
    send({ type: 'response.created', response: { id } })
    let at = 0
    for (const call of reply.calls ?? []) {
      const [namespace, name] = call.name.includes('/') ? call.name.split('/') as [string, string] : [undefined, call.name]
      const item = { type: 'function_call', id: `fc_${index}_${at}`, call_id: `call_${index}_${at}`, name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify(call.args ?? {}) }
      send({ type: 'response.output_item.added', output_index: at, item })
      send({ type: 'response.output_item.done', output_index: at, item })
      at++
    }
    if (reply.text !== undefined) {
      const item = { type: 'message', id: `m_${index}`, role: 'assistant', content: [{ type: 'output_text', text: reply.text }] }
      send({ type: 'response.output_item.added', output_index: at, item })
      send({ type: 'response.output_item.done', output_index: at, item })
    }
    mark('model-sent-calls')
    await wait(reply.usageAfterMs)
    const input = reply.input ?? 0
    send({ type: 'response.completed', response: { id, ...(reply.input === null ? {} : { usage: { input_tokens: input, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + 5 } }) } })
    mark('model-sent-usage')
    res.end()
  })
  await new Promise<void>(go => server.listen(0, '127.0.0.1', go))
  const port = (server.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${port}`, bodies, marks, mark, close: () => new Promise<void>(go => { server.closeAllConnections(); server.close(() => go()) }) }
}

export async function toolServer(tools: { name: string; run(args: Record<string, unknown>): string }[], mark: (what: string) => void): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
    const message = JSON.parse(raw) as { id?: number; method: string; params?: Record<string, unknown> }
    if (message.id === undefined) { res.writeHead(202); res.end(); return }
    let result: unknown = {}
    if (message.method === 'initialize') result = { protocolVersion: message.params?.['protocolVersion'], capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } }
    if (message.method === 'tools/list') result = { tools: tools.map(tool => ({ name: tool.name, description: tool.name, inputSchema: { type: 'object', properties: {} } })) }
    if (message.method === 'tools/call') {
      const tool = tools.find(one => one.name === message.params?.['name'])
      mark('tool-call-arrived')
      result = { content: [{ type: 'text', text: tool?.run((message.params?.['arguments'] ?? {}) as Record<string, unknown>) ?? 'no such tool' }] }
      mark('tool-call-answered')
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })
  await new Promise<void>(go => server.listen(0, '127.0.0.1', go))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, close: () => new Promise<void>(go => { server.closeAllConnections(); server.close(() => go()) }) }
}
