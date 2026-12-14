import type { AgentLoopStep, AgentTool } from './agent-loop.js'
import type { WebPage } from './web-types.js'
import { artifactId } from './file-work.js'

interface PageCheck {
  id: string; url: string; ready: string; present?: string[]; absent?: string[]; timeoutMs?: number
}
const text = { type: 'string', minLength: 1, maxLength: 2000 }
const pageUrl = { ...text, description: 'Exact URL from the latest browser observation, including redirects and path.' }
const words = { type: 'array', items: text, maxItems: 12 }
export function evidenceRegion(value: unknown, width: number, height: number): { x: number; y: number; width: number; height: number } | undefined {
  if (value === undefined || value === null) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Provide a rectangular viewport region.')
  const region = value as Record<string, unknown>
  if (Object.keys(region).length !== 4 || !['x', 'y', 'width', 'height'].every(key => Number.isSafeInteger(region[key]))) throw new Error('Region needs integer x, y, width and height in viewport CSS pixels.')
  const { x, y, width: w, height: h } = region as Record<string, number>
  if (x! < 0 || y! < 0 || w! < 1 || h! < 1 || x! + w! > width || y! + h! > height) throw new Error('The region is outside the current viewport. Inspect the page and select it again.')
  return { x: x!, y: y!, width: w!, height: h! }
}
const schema = (properties: object, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required })
const checkSchema = schema({ id: { ...text, description: 'A short stable name for this check.' }, url: pageUrl, ready: { ...text, description: 'Visible page text that shows the page is ready. Plain text, not a selector, script or loading-state name.' }, present: words, absent: words, timeoutMs: { type: 'integer', minimum: 0, maximum: 30000 } }, ['id', 'url', 'ready'])

export function checkPage(page: WebPage, check: PageCheck) {
  const content = [page.title, page.text, ...(page.controls ?? [])].join('\n')
  const base = { id: check.id, url: page.url, at: new Date().toISOString() }
  if (new URL(page.url).href !== new URL(check.url).href) return { ...base, status: 'inconclusive', reason: 'The current URL differs from the expected URL.', expectedUrl: check.url }
  if (page.wall) return { ...base, status: 'inconclusive', reason: 'The page requires the person to sign in or pass a check.' }
  if (!content.includes(check.ready)) return { ...base, status: 'inconclusive', reason: 'The literal ready text is not visible. Use page text, not a selector or script.', ready: check.ready }
  if (check.absent?.length && /\[Page extract truncated;/.test(page.text)) return { ...base, status: 'inconclusive', reason: 'A truncated page extract cannot establish absence.' }
  const missing = (check.present ?? []).filter(word => !content.includes(word))
  const unexpected = (check.absent ?? []).filter(word => content.includes(word))
  return { ...base, status: missing.length || unexpected.length ? 'failed' : 'passed', missing, unexpected, scope: 'Visible text only; not visual, behavioral, or whole-task correctness.' }
}

export function evidenceFault(steps: AgentLoopStep[]): string | undefined {
  const checks = new Map<string, boolean>()
  for (const step of steps) {
    if (!['verify', 'wait_for', 'upload_file', 'capture_evidence'].includes(step.tool) || step.seeded) continue
    let artifact = step.args.artifact
    if (step.tool === 'upload_file') { try { artifact = artifactId(artifact) } catch {} }
    const key = JSON.stringify(step.tool === 'capture_evidence' ? ['capture', step.args.name, step.args.url] : step.tool === 'upload_file' ? ['upload', artifact, step.args.url, step.args.target, step.args.confirmation] : ['check', step.args.id, step.args.url])
    try { const receipt = JSON.parse(step.observation); checks.set(key, step.tool === 'capture_evidence' ? typeof receipt.artifact === 'string' && typeof receipt.sha256 === 'string' : step.tool === 'upload_file' ? receipt.upload?.status === 'confirmed' : receipt.verification?.status === 'passed') }
    catch { checks.set(key, false) }
  }
  return [...checks.values()].some(passed => !passed) ? 'A requested evidence capture, page check or upload has not been confirmed. Report the failed or inconclusive result; do not claim completion.' : undefined
}

interface EvidenceHost {
  read(signal?: AbortSignal): Promise<WebPage>
  capture(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  upload(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
}

export function evidenceTools(host: EvidenceHost): AgentTool[] {
  const inspect = async (args: Record<string, unknown>, signal?: AbortSignal) => {
    const check = args as unknown as PageCheck
    if (!check.id || !check.ready || !/^https?:\/\//.test(check.url)) throw new Error('Provide a check id, exact http(s) URL, and positive ready-state text.')
    const deadline = Date.now() + Math.min(30000, Math.max(0, Number(check.timeoutMs) || 0))
    while (true) {
      signal?.throwIfAborted()
      const verification = checkPage(await host.read(signal), check)
      signal?.throwIfAborted()
      if (verification.status === 'passed' || Date.now() >= deadline) return JSON.stringify({ verification })
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('Stopped')) }
        const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, Math.min(500, Math.max(0, deadline - Date.now())))
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
      })
    }
  }
  const coordinate = { type: 'integer', minimum: 0, maximum: 16384 }
  const region = { ...schema({ x: coordinate, y: coordinate, width: { ...coordinate, minimum: 1 }, height: { ...coordinate, minimum: 1 } }, ['x', 'y', 'width', 'height']), description: 'A fixed rectangle in viewport CSS pixels from a fresh look; it does not follow scrolling. Leave out for the whole view.' }
  const captureSchema = schema({ name: { ...text, maxLength: 80, description: 'Plain output name without a directory or extension.' }, url: pageUrl, region, masks: { type: 'array', items: { ...text, maxLength: 300 }, maxItems: 12 }, issue: text, build: text, role: text, testData: text }, ['name', 'url'])
  return [
    { name: 'wait_for', effect: 'read', acts: false, description: 'Wait up to 30 seconds for an exact page URL, positive ready text and optional present/absent text. Returns passed, failed or inconclusive. Loading, login and truncated extracts are not proof of absence.', argsSchema: checkSchema, run: (args, context) => inspect({ ...args, timeoutMs: args.timeoutMs ?? 15000 }, context.signal) },
    { name: 'verify', effect: 'read', acts: false, description: 'Open a URL and check the fresh page for a ready text and for text that must be present or absent, waiting up to 30 seconds. Returns each check as passed, failed or inconclusive.', argsSchema: checkSchema, run: (args, context) => inspect(args, context.signal) },
    { name: 'capture_evidence', effect: 'act', acts: true, description: 'Save a masked picture of the page at a URL, with where it came from; selectors mask more. Returns a link to the picture, for the person to review before sharing.', argsSchema: captureSchema, run: async (args, context) => JSON.stringify(await host.capture(args, context.signal)) },
    { name: 'upload_file', effect: 'act', acts: false, description: 'Upload a file this chat made to one file input on one page, after the person approves the file and the destination. Returns the confirmation text the page showed.', argsSchema: schema({ artifact: { ...text, description: 'Copy the artifact field or engram-artifact link returned by an artifact-producing tool. Never a filesystem path.' }, url: pageUrl, target: text, confirmation: text }, ['artifact', 'url', 'target', 'confirmation']), run: async (args, context) => JSON.stringify(await host.upload(args, context.signal)) },
  ]
}
