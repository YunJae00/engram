import { DOCUMENT_BYTES, extractDocumentText, type WebPage } from 'core'
import { classifyWall } from './page-wall.js'

const NO_ROOM = /not enough free memory/i
const NO_BROWSER = /no Chrome-family browser found/i
const PLAIN_MAX_BYTES = 2_000_000
const PLAIN_TIMEOUT_MS = 10_000
const TEXT_CAP = 60_000
const PLAIN_TEXT_MIN = 200
const LINKS_MAX = 200

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (text: string): string => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
  if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
  const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
})
const words = (html: string): string => decode(html.replace(/<[^>]+>/g, ' ')).replace(/[ \t\r\f\v]+/g, ' ').trim()
const attribute = (html: string, name: string): string | undefined => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(html)
  return match ? decode(match[1] ?? match[2] ?? match[3] ?? '') : undefined
}

export function plainPage(html: string, url: string): WebPage {
  const title = words(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
  const body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  const links: { text: string; url: string }[] = []
  const seen = new Set<string>()
  for (const part of [body.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1\s*>/gi, ' '), body]) for (const match of part.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const text = words(match[4] ?? '')
    if (!text || links.length >= LINKS_MAX) continue
    try {
      const to = new URL(decode(match[1] ?? match[2] ?? match[3] ?? ''), url), key = `${to.href}\n${text}`
      if (/^https?:$/.test(to.protocol) && !seen.has(key)) { seen.add(key); links.push({ text: text.slice(0, 160), url: to.href }) }
    } catch {}
  }
  for (const form of body.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    if (links.length >= LINKS_MAX || !/^(get)?$/i.test(attribute(form[1] ?? '', 'method') ?? '')) continue
    const selects = [...(form[2] ?? '').matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select\s*>/gi)]
    if (selects.length !== 1 || /<input\b[^>]*\bname\s*=/i.test(form[2] ?? '')) continue
    const name = attribute(selects[0]![1] ?? '', 'name')
    if (!name) continue
    for (const option of (selects[0]![2] ?? '').matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option\s*>/gi)) {
      if (links.length >= LINKS_MAX) break
      const label = words(option[2] ?? '')
      const value = attribute(option[1] ?? '', 'value') ?? label
      if (!label || !value) continue
      try {
        const to = new URL(attribute(form[1] ?? '', 'action') || url, url)
        if (!/^https?:$/.test(to.protocol)) continue
        to.searchParams.set(name, value)
        const key = `${to.href}\n${label}`
        if (!seen.has(key)) { seen.add(key); links.push({ text: label.slice(0, 160), url: to.href }) }
      } catch {}
    }
  }
  const text = decode(body.replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/table)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\r\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim()
  let wall: ReturnType<typeof classifyWall> = null
  try { wall = classifyWall(url, title, text, /<input\b[^>]*\btype\s*=\s*["']?password/i.test(html)) } catch {}
  return { url, requestedUrl: url, title, ...(wall ? { wall } : {}), text: text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n[Page extract truncated; absence from this extract does not establish absence from the page.]` : text, links }
}

export async function fetchPlainPage(url: string, signal: AbortSignal | undefined, fetcher: (url: string, init: RequestInit) => Promise<Response>): Promise<WebPage> {
  const limit = AbortSignal.timeout(PLAIN_TIMEOUT_MS)
  const response = await fetcher(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit, credentials: 'omit', redirect: 'follow', headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.8' } })
  const type = response.headers.get('content-type') ?? '', kind = type.split(';')[0]!.trim().toLowerCase(), file = !!kind && !/html|text\/plain|xml/.test(kind)
  const status = response.status >= 400 ? { status: response.status } : {}
  if (file && kind !== 'application/pdf') { await response.body?.cancel().catch(() => undefined); return { url: response.url || url, requestedUrl: url, title: '', text: `${url} is a file of type ${kind}, not a page of text; it was not read.`, links: [], ...status } }
  const cap = file ? DOCUMENT_BYTES : PLAIN_MAX_BYTES
  const parts: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  try {
    while (reader && size < cap) { const { done, value } = await reader.read(); if (done) break; parts.push(value); size += value.length }
  } finally { await reader?.cancel().catch(() => undefined) }
  const bytes = Buffer.concat(parts).subarray(0, cap)
  if (file) {
    const text = size < cap ? await extractDocumentText('page.pdf', { bytes, signal }) : null
    return { url: response.url || url, requestedUrl: url, title: '', text: text ?? `${url} is a PDF document with no readable text${size < cap ? '' : ' within the size limit'}.`, links: [], ...status }
  }
  let html: string
  try { html = new TextDecoder(/charset=["']?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8').decode(bytes) } catch { html = new TextDecoder().decode(bytes) }
  const page = plainPage(html, response.url || url)
  return { ...page, requestedUrl: url, ...status }
}

export async function tabOrPlain<T>(tab: () => Promise<T>, plain: (() => Promise<WebPage>) | undefined, signal?: AbortSignal, waitMs = 8_000, stepMs = 1_000): Promise<{ tab: T } | { read: WebPage }> {
  let refusal: unknown
  const said = (error: unknown): string => String(error instanceof Error ? error.message : error)
  try { return { tab: await tab() } } catch (error) { if (!NO_ROOM.test(said(error)) && !NO_BROWSER.test(said(error))) throw error; refusal = error }
  const read = plain ? await plain().catch(() => undefined) : undefined
  if (read && read.text.length >= PLAIN_TEXT_MIN && !read.wall) return { read }
  for (const until = Date.now() + waitMs; NO_ROOM.test(said(refusal)) && Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, stepMs))
    signal?.throwIfAborted()
    try { return { tab: await tab() } } catch (error) { if (!NO_ROOM.test(said(error))) throw error; refusal = error }
  }
  if (read?.text.trim() || read?.wall) return { read }
  throw refusal
}
