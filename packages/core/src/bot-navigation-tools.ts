import type { AgentTool } from './agent-loop.js'
import type { BotToolDeps } from './bot-tools.js'
import { answersTheQuestion, askedCount, calendarDates, datedWithYear, defaultSearchTemplate, deriveSearchTemplate, inPeriod, newsTemplate, periodSince, resultDay, searchResults, searchUrlFor, withoutRepeats } from './search-template.js'
import { namedTarget, resolveResultLinks } from './search-links.js'
import { findOf, linkReport, pageReport, partOf, str } from './page-report.js'
import { pageTools } from './bot-page-tools.js'
import { browserReadBatch } from './browser-read-batch.js'
import { measuredCourier } from './harness-metrics.js'
import { formatAsk } from './ask.js'
import { localPageUrl } from './tool-args.js'
import { periodSpans } from './team-hire-tools.js'
export const HOST_TODAY = /^\S+ calendar, today first: .*$/gm

const signInAsk = (task: string | undefined, search = false): string => formatAsk(/[가-힣]/.test(task ?? '')
  ? search ? '열린 검색 페이지에서 로그인을 마치고 다 되면 알려줘.' : '열린 페이지에서 로그인이나 확인을 마치고 다 되면 알려줘.'
  : search ? 'Please sign in on the open search page, then tell me when it is done.' : 'Please sign in or complete the check in the open page, then tell me when it is done.', [])

const RESULTS_CAP = 8
const NEWS_CAP = 12
const NEWS_COUNTED_CAP = 16
const NEWS_FEW = 3
const RESULTS_PROSE_CAP = 1200
const RESULT_TITLE_CAP = 100
const RETRY_AFTER_MS = 2_500
const PAGE_TEXT_MIN = 400
const NAVIGATION_LINKS = 8

export function looksLikeSearchFor(url: string, task: string, page: { links?: { text: string; url: string }[] }): boolean {
  if (!deriveSearchTemplate(url) || (page.links?.length ?? 0) < NAVIGATION_LINKS) return false
  let params: string[]
  try {
    params = [...new URL(url).searchParams.values()]
  } catch {
    return false
  }
  return params.some((value) => value.trim().length >= 2 && answersTheQuestion(value, task))
}

function isFurniture(page: { text: string; links?: { text: string; url: string }[] }): boolean {
  const words = page.text.trim().length
  if (words >= PAGE_TEXT_MIN) return false
  return (page.links?.length ?? 0) >= NAVIGATION_LINKS || words === 0 || (words < 40 && !!page.links?.length)
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function isResultsPage(url: string, template: string): boolean {
  try {
    const page = new URL(url)
    const shape = new URL(template.replace('{q}', 'x'))
    if (page.host !== shape.host) return false
    const param = [...shape.searchParams.entries()].find(([, value]) => value === 'x')?.[0]
    return param ? page.searchParams.has(param) : page.pathname === shape.pathname
  } catch {
    return false
  }
}

export const ALREADY_READ = 'Already read whole in this turn, with nothing done on the page since. The same text again:'

export function navigationTools(deps: BotToolDeps): AgentTool[] {
  const tools: AgentTool[] = []
  const slow = new Set<string>()
  const insisted = new Set<string>()
  const read = new Map<string, string>()
  if (deps.courier) {
    const courier = measuredCourier(deps.courier, deps.onMetric)
    const batch = deps.batchReads !== false
    if (batch) tools.push(browserReadBatch(courier, deps.wallMet, deps.onMetric))
    tools.push(
      {
        name: 'open_page', effect: 'read', acts: false,
        description:
          'Open a web address or a local .html file in the built-in browser and read it. A long page comes in parts: part picks one, find jumps to the part holding a word.',
        argsSchema: { type: 'object', properties: { url: { type: 'string' }, part: { type: 'integer' }, find: { type: 'string' } }, required: ['url'] },
        async run(args, context) {
          const asked = str(args, 'url')
          const local = localPageUrl(asked)
          const url = local ?? asked
          const host = hostOf(url)
          if (!local && (!/^https?:\/\//i.test(url) || !host)) return 'open_page needs a full web address, starting with https://, or a local .html file as file:///… or its absolute path. Other local files are not opened in a browser, here or in another app.'
          if (local) {
            try {
              const page = await courier.fetchPage(local, context.signal)
              if (page.text.trim() || page.controls?.length) context.onObservedAfterAction?.()
              return pageReport(page, partOf(args), findOf(args))
            } catch (err) {
              if (context.signal?.aborted) throw err
              return `${local} could not be opened in the built-in browser (${err instanceof Error ? err.message.slice(0, 160) : String(err)}). Check the path; do not open it in another app or an external browser.`
            }
          }
          const key = JSON.stringify([url, partOf(args), findOf(args)])
          const held = read.get(key)
          if (held) {
            context.onObservedAfterAction?.()
            return `${ALREADY_READ}\n\n${held}`
          }
          const shape = deps.searchTemplate ? await deps.searchTemplate() : null
          if (shape && isResultsPage(url, shape))
            return `${url} is a results page — use search_web for it, or open one of the result addresses`
          if (host && slow.delete(host))
            return `${host} did not answer twice just now — try another route first (another page of the site, its menus, another source); open it again after those, when it may answer`
          let page: Awaited<ReturnType<typeof courier.fetchPage>>
          try {
            page = await courier.fetchPage(url, context.signal)
          } catch (err) {
            if (!/timeout|timed out|net::|ERR_|ECONNRESET|socket hang up|profile|lock/i.test(String(err)) || context.signal?.aborted) throw err
            await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS))
            try {
              page = await courier.fetchPage(url, context.signal)
            } catch (again) {
              if (host) slow.add(host)
              throw new Error(`${host} did not answer in time (${again instanceof Error ? again.message.slice(0, 160) : String(again)}). It may be slow or busy: take another route to the same thing, or come back to it later in the turn.`)
            }
          }
          if (page.wall) {
            deps.wallMet?.(url)
            return signInAsk(context.task)
          }
          if (deps.learnSearch && deps.searchTemplate && !(await deps.searchTemplate()) && looksLikeSearchFor(url, context.task ?? '', page))
            await deps.learnSearch(deriveSearchTemplate(url)!).catch(() => undefined)
          if (deps.guided !== false && isFurniture(page)) {
            if (insisted.has(url)) return linkReport(page)
            insisted.add(url)
            return `${pageReport(page, partOf(args), findOf(args))}\n\nThis page is mostly links: if the text above does not hold the answer, open one of the links, or search instead; if the whole list is wanted, call open_page again with the same address`
          }
          const refused = page.status && page.status >= 400
            ? `${url} answered ${page.status}${page.status === 404 || page.status === 410 ? ' (no such page)' : ''}: this address does not hold what was asked. Reach the right page from the site's own menus or search rather than guessing another address.\n\n`
            : ''
          const report = refused + pageReport(page, partOf(args), findOf(args))
          if (!refused && page.text.trim() && !page.faults?.length && !findOf(args) && !(shape && isResultsPage(page.url, shape))) {
            context.onObservedAfterAction?.()
            read.set(key, report)
          }
          return report
        },
        async runRich(args, context) {
          let observedAfterAction = false
          const text = await this.run(args, { ...context, onObservedAfterAction: () => { observedAfterAction = true } })
          return { text, ...(observedAfterAction ? { observedAfterAction: true } : {}) }
        },
      },
      {
        name: 'search_web', effect: 'read', acts: false,
        description: 'Search the web the way the person searches, their intranet included. Returns each result with its title, address, snippet and date; kind news searches news articles with outlet and date.',
        argsSchema: { type: 'object', properties: { query: { type: 'string' }, kind: { type: 'string', enum: ['news'] }, period: { type: 'string', enum: ['day', 'week', 'month'] } }, required: ['query'] },
        async run(args, context) {
          const query = str(args, 'query'), started = Date.now()
          if (!query) return 'search_web needs something to look for'
          const general = (await deps.searchTemplate?.()) || defaultSearchTemplate(context.task || query)
          const news = args['kind'] === 'news', chosen = ['day', 'week', 'month'].find(one => one === args['period']) as Parameters<typeof newsTemplate>[1]
          const asked = `${query} ${context.task ?? ''}`.replace(HOST_TODAY, ' '), asOf = new Date()
          const begun = periodSpans(asked, asOf).filter(span => span.from.getTime() <= asOf.getTime()).sort((a, b) => a.from.getTime() - b.from.getTime())[0]
          const period = news ? begun ? periodSince(begun.from, asOf) : chosen : undefined
          const template = news ? newsTemplate(general, period) : general
          const url = searchUrlFor(template, query)
          if (!url) return 'ASK: That saved search address no longer works — could you paste a fresh results page address?'
          let page: Awaited<ReturnType<typeof courier.fetchPage>>
          const wideUrl = period ? searchUrlFor(newsTemplate(general, 'year'), query) : null
          const wide = async (): Promise<typeof page | null> => wideUrl && wideUrl !== url ? courier.fetchPage(wideUrl, context.signal).catch((err: unknown) => { if (context.signal?.aborted) throw err; return null }) : null
          const count = askedCount(asked), together = !!period && count !== undefined
          let more: typeof page | null | undefined
          try { page = await courier.fetchPage(url, context.signal); if (together && !page.wall) more = await wide() } catch (err) {
            if (context.signal?.aborted) throw err
            return `the search for "${query}" did not run: the results page could not be loaded (${err instanceof Error ? err.message.slice(0, 200) : String(err)}). Nothing was searched, so this says nothing about what exists — search again once, or open a site that would hold it with open_page`
          }
          if (page.wall) return signInAsk(context.task, true)
          const at = page.url || url, now = new Date(), cap = news ? together ? NEWS_COUNTED_CAP : NEWS_CAP : RESULTS_CAP
          const list = (from: typeof page, where: string) => searchResults((from.links ?? []).map(link => ({ ...link, url: namedTarget(link.url) ?? link.url })), from.text, query, where, cap, now)
          const listed = list(page, at), counted = news && count !== undefined
          const fresh = period ? listed.filter(one => inPeriod(one.date, period, now)) : counted && !/(?:19|20)\d\d/.test(asked) ? listed.filter(one => inPeriod(one.date, 'year', now)) : listed
          const every = news ? withoutRepeats(fresh, query) : fresh
          const recent = counted ? [...every.filter(one => resultDay(one.date, now)), ...every.filter(one => !resultDay(one.date, now))] : every
          let older: typeof listed = []
          if (period && (together || recent.length < NEWS_FEW)) {
            if (!together) more = await wide()
            const have = new Set(recent.map(one => one.url)), day = (one: typeof listed[number]): number => resultDay(one.date, now)?.getTime() ?? 0
            const rest = (more && !more.wall ? list(more, more.url || wideUrl!) : listed).filter(one => !have.has(one.url) && inPeriod(one.date, 'year', now)).sort((a, b) => day(b) - day(a))
            older = withoutRepeats([...every, ...rest], query).slice(every.length).map(one => ({ ...one, date: datedWithYear(one.date, now) }))
          }
          const picked = [...recent, ...older].slice(0, cap)
          if (counted) deps.onMetric?.({ kind: 'tool', operation: 'news-pass', ms: Date.now() - started, counts: { pass: 1, recent: recent.length, older: older.length, kept: picked.length } })
          const behind = await resolveResultLinks(picked.map(one => ({ text: one.title, url: one.url })), at, courier.followRedirect?.bind(courier), context.signal)
          const links = picked.map((one, index) => ({ ...one, url: behind[index]?.url ?? one.url }))
          const found = [page.text, ...links.map((one) => `${one.title} ${one.url}`)].join(' ')
          if (links.length === 0 && !page.text.trim())
            return `the search for "${query}" returned an empty page: no results and no text${page.status ? ` (the search site answered ${page.status})` : ''}. The results did not load, which is not the same as nothing existing — search again once in other words, or open a site that would hold it with open_page`
          if (!answersTheQuestion(found, query))
            return `nothing that came back has anything to do with "${query}" — search again in other words, or open a site that would hold it; ask the person only if the request does not say what to work on`
          if (links.length === 0 && page.text.trim().length < PAGE_TEXT_MIN)
            return `the search for "${query}" came back empty`
          return [
            `results for "${query}" at ${page.url || url}:`,
            ...(links.length > 0
              ? [
                  `Results, each as title — its own address — what it says — its date. Answer from them when they hold the fact and cite that result's address. When none of them shows it, open the likeliest one${batch ? ' (read_pages for several)' : ''} and answer from that page; a fact is missing only when a page you read lacks it.`,
                  ...(period && older.length ? [`${recent.length ? `The first ${recent.length} are from the last ${period}; the ones after them are` : `None is from the last ${period}: these are`} older, most recent first, and say their year. Each row is a different event. When the recent ones hold fewer of what the person asked for than the number they asked for, the next most recent older ones fill that number, each with its own date and year.`] : []),
                  ...(counted ? [`They asked for ${count}: list the ${count} rows that are what they asked for, each with its own article address and its date; a row that only touches the topic (a statistic, a plan, an opinion piece) is not one. When a title does not say enough, open the article${batch ? ' (read_pages)' : ''}. When fewer than ${count} are here, search once more in other words before you answer.`] : []),
                  ...links.map(one => `- ${[one.title.slice(0, RESULT_TITLE_CAP), one.url, one.snippet, one.date].filter(Boolean).join(' — ')}`),
                  '',
                ]
              : []),
            period && fresh.length < listed.length ? '' : calendarDates(page.text.slice(0, RESULTS_PROSE_CAP), now, false, /[가-힣]/.test(query) || undefined),
          ].join('\n')
        },
      },
      {
        name: 'read_open_page', effect: 'read', acts: false,
        description:
            'Read the page that is open, form values included. A delta replaces only the lines it names; a long page comes in parts (part, find). An unchanged page is not proof that something worked.',
        argsSchema: { type: 'object', properties: { part: { type: 'integer' }, find: { type: 'string' } } },
        async run(args, context) {
          if (!courier.readOpen) return 'nothing is open — use open_page first'
          const page = await courier.readOpen(context.signal)
          if (page.wall) {
            deps.wallMet?.(page.url)
            return signInAsk(context.task)
          }
          if (!page.text.trim())
            return 'the open page shows nothing readable - it may draw itself with scripts, or hold nothing; read_open_page again in a moment, look at it with look, and say which is unknown rather than reporting an empty result'
          return pageReport(page, partOf(args), findOf(args))
        },
      },
    )
    tools.push(...pageTools({ wallMet: deps.wallMet }, courier))
  }

  return tools.map(tool => tool.name === 'open_page' ? tool : {
    ...tool,
    run: (args, context) => { read.clear(); return tool.run(args, context) },
    ...(tool.runRich ? { runRich: (args, context) => { read.clear(); return tool.runRich!(args, context) } } : {}),
  })
}
