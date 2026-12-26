import type { AgentTool } from './agent-loop.js'
import type { WebCourier } from './web-types.js'
import type { HarnessMetric } from './harness-metrics.js'
import { pageReport } from './page-report.js'
import { checkPage } from './work-evidence.js'
import { pastWall, WALL_UNREAD, type SignIn } from './bot-page-tools.js'

const NOT_READY = 'The page loaded but its ready text was not found; it is read as it is.'

export function parseReadBatch(observation: string): { completed: number; requested: number; pages: { url: string; ready: boolean; observation: string; status?: number }[] } | undefined {
  try {
    const result = JSON.parse(observation.replace(/^that did not work: /, ''))
    if (!Array.isArray(result.pages) || !Number.isInteger(result.requested) || result.requested < 1 || result.requested > 4
      || !result.pages.every((page: { url?: unknown; ready?: unknown; observation?: unknown }) => typeof page.url === 'string' && typeof page.ready === 'boolean' && typeof page.observation === 'string')
      || result.completed !== result.pages.filter((page: { ready: boolean }) => page.ready).length || result.pages.length > result.requested) return undefined
    return result
  } catch { return undefined }
}

function normalizedUrl(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid page URL')
  url.hostname = url.hostname.replace(/^www\./, '')
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  url.hash = ''
  return url.href
}

export function browserReadBatch(courier: WebCourier, signIn?: SignIn, emit?: (metric: HarnessMetric) => void): AgentTool {
  return {
    name: 'read_pages', effect: 'read', acts: false, parallel: true,
    description: 'Read 1 to 4 known web addresses in order in the current tab, each checked for its ready text. Stops at the first mismatch, sign-in or error and never submits.',
    argsSchema: { type: 'object', properties: { pages: { type: 'array', minItems: 1, maxItems: 4, items: {
      type: 'object', properties: { url: { type: 'string' }, ready: { type: 'string' }, find: { type: 'string' } }, required: ['url', 'ready'], additionalProperties: false,
    } } }, required: ['pages'], additionalProperties: false },
    async run(args, context) {
      const pages = args['pages']
      if (Object.keys(args).some(key => key !== 'pages')) throw new Error('Only page reads are supported')
      if (!Array.isArray(pages) || pages.length < 1 || pages.length > 4) throw new Error('read_pages requires 1–4 pages')
      const requests = pages.map(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid page request')
        if (Object.keys(value).some(key => !['url', 'ready', 'find'].includes(key))) throw new Error('Only URL, ready and find are supported')
        const { url, ready, find } = value as Record<string, unknown>
        if (typeof url !== 'string' || url.length > 4096 || typeof ready !== 'string' || !ready.trim() || ready.length > 200
          || (find !== undefined && (typeof find !== 'string' || find.length > 80))) throw new Error('Each page needs a URL and short literal ready text')
        const parsed = new URL(url)
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Only HTTP(S) URLs without embedded credentials are allowed')
        return { url: parsed.href, ready, find: typeof find === 'string' ? find : '' }
      })
      const reports: { url: string; ready: boolean; status?: number; observation: string }[] = []
      let completed = 0
      try {
        for (const request of requests) {
          context.signal?.throwIfAborted()
          const first = await courier.fetchPage(request.url, context.signal)
          const page = await pastWall(first, signIn, () => courier.fetchPage(request.url, context.signal), context)
          context.signal?.throwIfAborted()
          if (!page) {
            reports.push({ url: first.url, ready: false, observation: WALL_UNREAD })
            return `${completed ? '' : 'that did not work: '}${JSON.stringify({ summary: `Batch stopped: ${completed}/${requests.length} readiness checks passed. ${WALL_UNREAD}`, completed, requested: requests.length, pages: reports })}`
          }
          const destinationMatches = normalizedUrl(page.url) === normalizedUrl(request.url) || page.requestedUrl === request.url
          const failed = !destinationMatches || page.dialog && !page.text.trim() || page.status && page.status >= 400 || page.faults?.length
          const ready = !failed && checkPage(page, { id: `page-${completed + 1}`, url: page.url, ready: request.ready }).status === 'passed'
          reports.push({ url: page.url, ready, ...(page.status ? { status: page.status } : {}), observation: `${ready || failed ? '' : `${NOT_READY}\n\n`}${pageReport(page, 1, request.find)}` })
          if (failed) {
            return `${completed ? '' : 'that did not work: '}${JSON.stringify({ summary: `Batch stopped: ${completed}/${requests.length} readiness checks passed. Inspect the failed page; do not repeat completed reads.`, completed, requested: requests.length, pages: reports })}`
          }
          if (ready) completed++
        }
        return JSON.stringify({ summary: `Batch read: ${completed}/${requests.length} readiness checks passed. Page readiness is not task completion.`, completed, requested: requests.length, pages: reports })
      } catch (error) {
        if (!reports.length) context.signal?.throwIfAborted()
        return `${completed ? '' : 'that did not work: '}${JSON.stringify({ summary: `Batch stopped: ${completed}/${requests.length} readiness checks passed; the next read failed. Continue only unfinished reads.`, error: error instanceof Error ? error.message : String(error), completed, requested: requests.length, pages: reports })}`
      } finally { emit?.({ kind: 'batch', completed, requested: requests.length }) }
    },
  }
}
