import { createServer } from 'node:http'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeAgentBrowser, findChrome, initAgentBrowser, resetLane, setAgentBrowser } from '../src/main/agent-browser.js'
import { availableMemory } from '../src/main/available-memory.js'
import { agentCourier } from '../src/main/agent-courier.js'
import { initLog } from '../src/main/flog.js'

const web = process.argv[2] === 'web', delayMs = Number(process.argv[3] ?? 150), blocks = Number(process.argv[4] ?? 400)
const root = join(fileURLToPath(new URL('../../../', import.meta.url)), 'tmp', 'samples', 'first-search')
await rm(root, { recursive: true, force: true })
await mkdir(root, { recursive: true })
initLog(join(root, 'logs'))
initAgentBrowser({ profileDir: join(root, 'profile'), downloads: join(root, 'downloads'), freeMemory: availableMemory })
if (process.env['PROBE_NO_SANDBOX'] === '1') {
  const shim = join(root, 'browser.sh')
  await writeFile(shim, `#!/bin/sh\nexec "${await findChrome()}" --no-sandbox "$@"\n`)
  await chmod(shim, 0o755)
  setAgentBrowser(shim)
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const picture = Buffer.concat([PIXEL, Buffer.alloc(60_000)])
const block = (n: number): string => `<div class="row"><a href="/page/${n}">Ferry timetable ${n} for the northern harbour</a><p>Departures every ${n % 7 + 2} hours, <b>fare ${1200 + n * 13}</b> per seat, <span>cabins</span> and <i>car deck</i> listed by pier.</p><img src="/img/${n % 24}.png" width="40" height="40"><span>2026-12-${String(n % 28 + 1).padStart(2, '0')}</span><ul><li><button>Save</button></li><li><a href="/more/${n}">More</a></li></ul></div>`
const html = (title: string, count: number): string => `<!doctype html><html><head><title>${title}</title><link rel="stylesheet" href="/style/base.css"><link rel="stylesheet" href="/style/rows.css"></head><body><h1>${title}</h1><div class="veil">Members only: sign in to see the saved timetables.</div>${Array.from({ length: count }, (_, n) => block(n)).join('')}<script src="/js/rows.js"></script></body></html>`
const css = (name: string): string => name.includes('base') ? '@font-face{font-family:Pier;src:url(/font/pier.woff2)}body{font-family:Pier,sans-serif}.veil{display:none}' : Array.from({ length: 300 }, (_, n) => `.row:nth-child(${n + 1}){padding:${8 + n % 5}px;border-bottom:1px solid #ddd;box-shadow:0 0 ${n % 4}px #999}`).join('')
const script = 'for (const row of document.querySelectorAll(".row")) { row.dataset.w = String(row.getBoundingClientRect().width); row.classList.add("seen") }'
const asked = new Map<string, number>(), sent = new Map<string, number>()
const kindOf = (url: string): string => /^\/(img|style|font|js)\//.exec(url)?.[1] ?? 'html'
const server = createServer((request, response) => {
  const url = request.url ?? '', kind = kindOf(url)
  asked.set(kind, (asked.get(kind) ?? 0) + 1)
  setTimeout(() => {
    const [type, body] = kind === 'img' ? ['image/png', picture] as const : kind === 'style' ? ['text/css', css(url)] as const : kind === 'font' ? ['font/woff2', Buffer.alloc(40_000)] as const : kind === 'js' ? ['text/javascript', script] as const : ['text/html; charset=utf-8', html(url, url.startsWith('/search') ? blocks : Math.round(blocks / 2))] as const
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
    response.end(body, () => { if (kind === 'html') sent.set(url, performance.now()) })
  }, delayMs)
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const TOPICS = ['서울 날씨', '부산 날씨', '제주 날씨', '대구 날씨', '광주 날씨', '인천 날씨', '대전 날씨', '울산 날씨', '강릉 날씨', '전주 날씨', '여수 날씨', '경주 날씨', '춘천 날씨', '속초 날씨', '포항 날씨', '목포 날씨', '안동 날씨', '통영 날씨', '수원 날씨', '청주 날씨', '원주 날씨']
let topic = 0
const network = { fetch: (url: string, init: RequestInit) => fetch(url, init), follow: async () => null }
interface Read { total: number; network: number | null; chars: number; veil: boolean }
async function search(lane: string, n: number, from: number): Promise<Read> {
  const path = `/search?q=${lane}-${n}`, url = web ? `https://search.naver.com/search.naver?query=${encodeURIComponent(TOPICS[topic++ % TOPICS.length]!)}` : `${at}${path}`
  const page = await agentCourier({ network, handedBack: () => null, lane }).fetchPage(url)
  const done = performance.now(), text = 'text' in page ? String(page.text) : ''
  return { total: Math.round(done - from), network: web ? null : Math.round((sent.get(path) ?? done) - from), chars: text.length, veil: text.includes('Members only') }
}
const middle = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
async function round(name: string, lanes: number, each: number): Promise<void> {
  asked.clear()
  const names = Array.from({ length: lanes }, (_, n) => `${name}-${n + 1}`)
  const from = performance.now()
  const rows = (await Promise.all(names.flatMap(lane => Array.from({ length: each }, (_, n) => search(lane, n, from))))).sort((a, b) => a.total - b.total)
  const totals = rows.map(row => row.total), nets = rows.flatMap(row => row.network === null ? [] : [row.network])
  console.log(JSON.stringify({ round: name, searches: rows.length, total: { min: totals[0], median: middle(totals), max: totals.at(-1) }, ...(nets.length ? { network: { median: middle(nets), max: Math.max(...nets) }, drawing: { median: middle(rows.map(row => row.total - row.network!)), max: Math.max(...rows.map(row => row.total - row.network!)) } } : {}), chars: middle(rows.map(row => row.chars)), veilRead: rows.filter(row => row.veil).length, requests: Object.fromEntries(asked) }))
  for (const lane of names) await resetLane(lane)
}

await round('warm-up', 1, 1)
await round('one', 1, 1)
await round('five', 5, 1)
await round('fifteen', 5, 3)
await round('one-again', 1, 1)
await closeAgentBrowser({ force: true })
server.close()
await new Promise(wait => setTimeout(wait, 300))
console.log((await readFile(join(root, 'logs', 'engram-main.log'), 'utf8')).split('\n').filter(line => / \[(browser|agent-browser)\] /.test(line)).join('\n'))
