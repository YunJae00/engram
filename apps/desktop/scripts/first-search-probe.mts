import { createServer } from 'node:http'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeAgentBrowser, findChrome, initAgentBrowser, openLaneAhead, resetLane, setAgentBrowser, startAgentBrowser } from '../src/main/agent-browser.js'
import { availableMemory } from '../src/main/available-memory.js'
import { agentCourier } from '../src/main/agent-courier.js'
import { initLog } from '../src/main/flog.js'

const parts = Number(process.argv[2] ?? 5), delayMs = Number(process.argv[3] ?? 0), blocks = Number(process.argv[4] ?? 400), ahead = process.argv[5] === 'ahead', aheadMs = Number(process.argv[6] ?? 3_000), sessionMs = Number(process.argv[7] ?? 1_500)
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

const block = (n: number): string => `<div class="row" style="padding:8px;border-bottom:1px solid #ddd"><a href="/page/${n}">Ferry timetable ${n} for the northern harbour</a><p>Departures every ${n % 7 + 2} hours, <b>fare ${1200 + n * 13}</b> per seat, <span>cabins</span> and <i>car deck</i> listed by pier.</p><span>2026-12-${String(n % 28 + 1).padStart(2, '0')}</span><ul><li><button>Save</button></li><li><a href="/more/${n}">More</a></li></ul></div>`
const html = (title: string, count: number): string => `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${Array.from({ length: count }, (_, n) => block(n)).join('')}</body></html>`
const server = createServer((request, response) => {
  setTimeout(() => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(request.url ?? '', request.url?.startsWith('/search') ? blocks : Math.round(blocks / 2)))
  }, delayMs)
})
await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening))
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const network = { fetch: (url: string, init: RequestInit) => fetch(url, init), follow: async () => null }
async function firstSearch(lane: string, from: number): Promise<{ lane: string; results: number; pages: number; total: number }> {
  const courier = agentCourier({ network, handedBack: () => null, lane })
  await courier.fetchPage(`${at}/search?q=${lane}`)
  const results = performance.now()
  await Promise.all([1, 2].map(n => courier.fetchPage(`${at}/page/${lane}-${n}`)))
  const done = performance.now()
  return { lane, results: Math.round(results - from), pages: Math.round(done - results), total: Math.round(done - from) }
}
async function round(name: string, count: number): Promise<void> {
  const lanes = Array.from({ length: count }, (_, n) => `${name}-${n + 1}`)
  if (ahead) {
    startAgentBrowser()
    await new Promise(wait => setTimeout(wait, aheadMs))
    for (const lane of lanes) openLaneAhead(lane)
    await new Promise(wait => setTimeout(wait, sessionMs))
  }
  const from = performance.now()
  const rows = await Promise.all(lanes.map(lane => firstSearch(lane, from)))
  console.log(JSON.stringify({ round: name, parts: count, ahead, worstResults: Math.max(...rows.map(row => row.results)), worstTotal: Math.max(...rows.map(row => row.total)), rows }))
  for (const lane of lanes) await resetLane(lane)
}

await round('cold-one', 1)
await round('warm-one', 1)
await closeAgentBrowser({ force: true })
await round('cold-many', parts)
await round('warm-many', parts)
await closeAgentBrowser({ force: true })
server.close()
await new Promise(wait => setTimeout(wait, 300))
console.log((await readFile(join(root, 'logs', 'engram-main.log'), 'utf8')).split('\n').filter(line => / \[(browser|agent-browser)\] /.test(line)).join('\n'))
