import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { BlockList, isIP, type AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { ConnectorError, type Connector, type ConnectorClient, type ConnectorFault, type RemoteTool } from 'core'

export interface SecretStore {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

interface SignIn { tokens?: OAuthTokens; client?: OAuthClientInformationMixed; verifier?: string }

const TIMEOUTS = { reach: 20_000, signIn: 300_000, call: 30_000 }
const NO_RETURN = 'http://127.0.0.1/callback'

const PRIVATE = new BlockList()
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const) PRIVATE.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10]] as const) PRIVATE.addSubnet(network, prefix, 'ipv6')

export function connectorAddressRule(options: { loopback?: boolean } = {}): (address: string) => string | undefined {
  return address => {
    if (!URL.canParse(address)) return 'Not a web address.'
    const url = new URL(address), host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (url.username || url.password) return 'Keys are not typed into chat.'
    if (options.loopback && host === '127.0.0.1' && ['http:', 'https:'].includes(url.protocol)) return undefined
    if (url.protocol !== 'https:') return 'Only https addresses are connected.'
    const family = isIP(host)
    if (family ? PRIVATE.check(host, family === 4 ? 'ipv4' : 'ipv6') : !host.includes('.') || /(^|\.)(localhost|local)$/.test(host)) return 'Only services on the public internet are connected.'
    return undefined
  }
}

export function memorySecrets(): SecretStore {
  const kept = new Map<string, string>()
  return {
    get: async key => kept.get(key),
    set: async (key, value) => { kept.set(key, value) },
    delete: async key => { kept.delete(key) },
    keys: async () => [...kept.keys()],
  }
}

const until = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => Promise.race([work, new Promise<never>((_, reject) => {
  if (signal.aborted) reject(signal.reason)
  signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})])

export function connectorClient(deps: { secrets: SecretStore; openBrowser(url: string): Promise<void>; loopback?: boolean; timeouts?: Partial<typeof TIMEOUTS> }): ConnectorClient {
  const limits = { ...TIMEOUTS, ...deps.timeouts }, rule = connectorAddressRule({ loopback: deps.loopback })
  const kept = async (id: string): Promise<SignIn> => JSON.parse(await deps.secrets.get(id) ?? '{}') as SignIn
  const keep = async (id: string, change: SignIn): Promise<void> => deps.secrets.set(id, JSON.stringify({ ...await kept(id), ...change }))

  async function session<T>(connector: Pick<Connector, 'id' | 'address'>, signIn: boolean, ms: number, outer: AbortSignal | undefined, work: (client: Client, signal: AbortSignal) => Promise<T>): Promise<T> {
    let deadline = AbortSignal.any([AbortSignal.timeout(ms), ...outer ? [outer] : []])
    let fault: ConnectorFault | undefined
    let back: { url: string; code: Promise<string | undefined>; close(): void } | undefined
    const state = randomBytes(16).toString('hex')
    const noted = (found: ConnectorFault): ConnectorError => { fault ??= found; return new ConnectorError(found) }
    const guarded: FetchLike = async (url, init) => {
      const refused = rule(String(url))
      if (refused) throw noted('unreachable')
      return fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline })
    }
    const provider: OAuthClientProvider = {
      get redirectUrl() { return back?.url ?? NO_RETURN },
      get clientMetadata() { return { client_name: 'Engram', redirect_uris: [back?.url ?? NO_RETURN], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' } },
      state: () => state,
      clientInformation: async () => {
        const client = (await kept(connector.id)).client
        return back && client && !('redirect_uris' in client && client.redirect_uris.includes(back.url)) ? undefined : client
      },
      saveClientInformation: client => keep(connector.id, { client }),
      tokens: async () => (await kept(connector.id)).tokens,
      saveTokens: tokens => keep(connector.id, { tokens }),
      saveCodeVerifier: verifier => keep(connector.id, { verifier }),
      codeVerifier: async () => (await kept(connector.id)).verifier ?? '',
      invalidateCredentials: async scope => {
        if (scope === 'all') await deps.secrets.delete(connector.id)
        else if (scope !== 'discovery') await keep(connector.id, { [scope]: undefined })
      },
      saveDiscoveryState: async found => {
        if (!found.authorizationServerMetadata) throw noted('needs_key')
        if (!signIn && !(await kept(connector.id)).client) throw noted('needs_sign_in')
        back ??= signIn ? await listenForCode(state) : undefined
      },
      redirectToAuthorization: async url => {
        if (!signIn) throw noted('needs_sign_in')
        await deps.openBrowser(url.href)
      },
    }
    const open = async (): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> => {
      const transport = new StreamableHTTPClientTransport(new URL(connector.address), { authProvider: provider, fetch: guarded })
      const client = new Client({ name: 'Engram', version: '1.0.0' })
      await client.connect(transport, { signal: deadline, timeout: ms })
      return { client, transport }
    }
    let client: Client | undefined
    try {
      try { client = (await open()).client } catch (error) {
        if (!(error instanceof UnauthorizedError) || !back || fault) throw error
        const code = await until(back.code, AbortSignal.any([AbortSignal.timeout(limits.signIn), ...outer ? [outer] : []])).catch(() => undefined)
        if (!code) throw noted('not_signed_in')
        deadline = AbortSignal.any([AbortSignal.timeout(ms), ...outer ? [outer] : []])
        await new StreamableHTTPClientTransport(new URL(connector.address), { authProvider: provider, fetch: guarded }).finishAuth(code)
        client = (await open()).client
      }
      return await work(client, deadline)
    } catch (error) {
      if (outer?.aborted) throw error
      if (error instanceof ConnectorError) throw error
      throw new ConnectorError(fault ?? (deadline.aborted ? 'timed_out' : error instanceof UnauthorizedError || error instanceof StreamableHTTPError && error.code === 401 ? 'needs_sign_in' : 'unreachable'))
    } finally {
      back?.close()
      await client?.close()
    }
  }

  return {
    reach: (connector, signal, signIn = true) => session(connector, signIn, limits.reach, signal, async (client, deadline) => {
      const tools: RemoteTool[] = []
      let cursor: string | undefined
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { signal: deadline, timeout: limits.reach })
        tools.push(...page.tools.map(tool => ({ name: tool.name, description: tool.description ?? '', schema: tool.inputSchema, readOnly: tool.annotations?.readOnlyHint === true })))
        cursor = page.nextCursor
      } while (cursor)
      return tools
    }),
    call: (connector, tool, args, signal) => session(connector, false, limits.call, signal, async (client, deadline) => {
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal: deadline, timeout: limits.call })
      return (result.content as { type: string; text?: string }[]).map(part => part.type === 'text' ? part.text ?? '' : `[${part.type}]`).join('\n')
    }),
    forget: connector => deps.secrets.delete(connector.id),
    signedIn: () => deps.secrets.keys(),
  }
}

async function listenForCode(state: string): Promise<{ url: string; code: Promise<string | undefined>; close(): void }> {
  let settle: (code: string | undefined) => void = () => undefined
  const code = new Promise<string | undefined>(resolve => { settle = resolve })
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/callback') { response.writeHead(404).end(); return }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('Engram: you can close this tab.')
    settle(url.searchParams.get('state') === state ? url.searchParams.get('code') ?? undefined : undefined)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`, code, close: () => { server.closeAllConnections(); server.close() } }
}
