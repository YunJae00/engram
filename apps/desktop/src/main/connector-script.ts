import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

export interface ScriptedTool { name: string; description: string; readOnly?: boolean; schema?: object; result: string; wait?: number }

const secret = (): string => randomBytes(16).toString('hex')
const bodyOf = async (request: IncomingMessage): Promise<string> => {
  let text = ''
  for await (const chunk of request) text += String(chunk)
  return text
}

export async function serveConnector(script: { tools: ScriptedTool[]; signIn?: true | 'key' }): Promise<{ address: string; calls: { tool: string; args: unknown }[]; requests(): number; expire(): void; close(): Promise<void> }> {
  const calls: { tool: string; args: unknown }[] = []
  const tokens = new Set<string>(), refreshes = new Set<string>(), codes = new Set<string>()
  let requests = 0, base = ''
  const issue = () => {
    const access = secret(), refresh = secret()
    tokens.add(access); refreshes.add(refresh)
    return { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh }
  }
  const server = createServer(async (request, response) => {
    requests += 1
    const url = new URL(request.url ?? '/', base)
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
    if (script.signIn === true && url.pathname === '/.well-known/oauth-authorization-server') return send(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] })
    if (script.signIn === true && url.pathname === '/register') return send(201, { ...JSON.parse(await bodyOf(request)) as object, client_id: secret() })
    if (script.signIn === true && url.pathname === '/authorize') {
      const code = secret()
      codes.add(code)
      return send(302, {}, { location: `${url.searchParams.get('redirect_uri')}?code=${code}&state=${url.searchParams.get('state')}` })
    }
    if (script.signIn === true && url.pathname === '/token') {
      const form = new URLSearchParams(await bodyOf(request))
      const known = form.get('grant_type') === 'authorization_code' ? codes.delete(form.get('code') ?? '') : refreshes.delete(form.get('refresh_token') ?? '')
      return known ? send(200, issue()) : send(400, { error: 'invalid_grant' })
    }
    if (url.pathname !== '/mcp') return send(404, {})
    if (script.signIn && !tokens.has(request.headers.authorization?.replace(/^Bearer /, '') ?? '')) return send(401, {}, { 'www-authenticate': 'Bearer' })
    const mcp = new Server({ name: 'scripted', version: '1.0.0' }, { capabilities: { tools: {} } })
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: script.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: { type: 'object' as const, ...tool.schema }, ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}) })),
    }))
    mcp.setRequestHandler(CallToolRequestSchema, async call => {
      const tool = script.tools.find(one => one.name === call.params.name)
      calls.push({ tool: call.params.name, args: call.params.arguments })
      if (tool?.wait) await delay(tool.wait)
      return { content: [{ type: 'text', text: tool?.result ?? '' }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.on('close', () => { void mcp.close() })
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    address: `${base}/mcp`,
    calls,
    requests: () => requests,
    expire: () => { tokens.clear(); refreshes.clear() },
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
