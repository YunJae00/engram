import { writeJsonFile } from './json-file.js'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadBots } from './bots.js'
import { teammates } from './company-tools.js'
import { TEAM_MAX_DEPTH } from './delegated-tasks.js'
import type { VaultPaths } from './vault.js'

export interface LinkRule { from: string; to: string; days?: number[]; hours?: { from: number; to: number }; perHour?: number; approve?: true }
export interface LinkExchange { at: string; from: string; to: string; outcome: 'delivered' | 'blocked'; reason?: string; split?: true }
export interface StaffLinks { rules: LinkRule[]; log: LinkExchange[] }
export interface Mate { id: string; name: string; role: string }
export interface Asker { id: string; hop: number; path: readonly string[] }
export type LinkDecision = { ok: true; rule: LinkRule } | { ok: false; reason: string }

export const LINK_PER_HOUR = 6
export const LINK_PER_DAY = 40
const LOG_KEEP = 500
const HOUR_MS = 3_600_000

const hour = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 24
export const validRule = (r: unknown): r is LinkRule => {
  const rule = r as Partial<LinkRule> | null
  return !!rule && typeof rule.from === 'string' && !!rule.from && typeof rule.to === 'string' && !!rule.to
    && (rule.days === undefined || Array.isArray(rule.days) && rule.days.length > 0 && rule.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6))
    && (rule.hours === undefined || hour(rule.hours?.from) && hour(rule.hours?.to) && rule.hours.from !== rule.hours.to)
    && (rule.perHour === undefined || Number.isInteger(rule.perHour) && rule.perHour > 0)
    && (rule.approve === undefined || rule.approve === true)
}
const validExchange = (e: unknown): e is LinkExchange => {
  const one = e as Partial<LinkExchange> | null
  return !!one && typeof one.from === 'string' && typeof one.to === 'string' && Number.isFinite(Date.parse(one.at ?? '')) && (one.outcome === 'delivered' || one.outcome === 'blocked') && (one.reason === undefined || typeof one.reason === 'string') && (one.split === undefined || one.split === true)
}
export const countsToCap = (one: LinkExchange): boolean => one.outcome === 'delivered' && !one.split

const covers = (end: string, mate: Mate): boolean => end === mate.id || end === mate.role
const within = (span: { from: number; to: number }, at: number): boolean => span.from < span.to ? at >= span.from && at < span.to : at >= span.from || at < span.to

export function linkDecision(rules: readonly LinkRule[], roster: readonly Mate[], log: readonly LinkExchange[], from: Asker, to: string, now = new Date()): LinkDecision {
  const asker = roster.find(m => m.id === from.id), target = roster.find(m => m.id === to)
  if (!target) return { ok: false, reason: 'target-gone' }
  if (to === from.id) return { ok: false, reason: 'self' }
  if (from.path.includes(to)) return { ok: false, reason: 'loop' }
  if (from.hop >= TEAM_MAX_DEPTH) return { ok: false, reason: 'hop' }
  const own = asker ? rules.filter(r => covers(r.from, asker)) : []
  const matching = own.length ? own.filter(r => covers(r.to, target)) : [{ from: from.id, to }]
  if (!matching.length) return { ok: false, reason: 'no rule' }
  const onDay = matching.filter(r => !r.days || r.days.includes(now.getDay()))
  if (!onDay.length) return { ok: false, reason: 'outside days' }
  const clock = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600
  const inHours = onDay.filter(r => !r.hours || within(r.hours, clock))
  if (!inHours.length) return { ok: false, reason: 'outside hours' }
  const delivered = log.filter(countsToCap), at = now.getTime()
  const pair = delivered.filter(e => e.from === from.id && e.to === to && Date.parse(e.at) > at - HOUR_MS && Date.parse(e.at) <= at).length
  const open = inHours.filter(r => pair < (r.perHour ?? LINK_PER_HOUR))
  if (!open.length) return { ok: false, reason: 'pair-limit' }
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (delivered.filter(e => Date.parse(e.at) >= midnight && Date.parse(e.at) <= at).length >= LINK_PER_DAY) return { ok: false, reason: 'daily-limit' }
  return { ok: true, rule: open.find(r => r.approve) ?? open[0]! }
}

export const addressable = (rules: readonly LinkRule[], roster: readonly Mate[], log: readonly LinkExchange[], from: Asker, now = new Date()): Mate[] =>
  roster.filter(m => linkDecision(rules, roster, log, from, m.id, now).ok)

export const linkRoster = async (paths: VaultPaths, self = ''): Promise<Mate[]> => teammates(await loadBots(paths), self).map(bot => ({ id: bot.id, name: bot.name.trim(), role: bot.label?.trim() ?? '' }))

const file = (paths: VaultPaths): string => join(paths.cache, 'staff-links.json')

async function readRaw(paths: VaultPaths): Promise<{ rules: unknown[]; log: unknown[] }> {
  try {
    const raw = JSON.parse(await readFile(file(paths), 'utf8')) as { rules?: unknown; log?: unknown } | null
    return { rules: Array.isArray(raw?.rules) ? raw.rules : [], log: Array.isArray(raw?.log) ? raw.log : [] }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { rules: [], log: [] }
    throw error
  }
}

export async function readLinks(paths: VaultPaths): Promise<StaffLinks> {
  const raw = await readRaw(paths)
  return { rules: raw.rules.filter(validRule), log: raw.log.filter(validExchange) }
}

let queue: Promise<unknown> = Promise.resolve()
export function changeLinks<T>(paths: VaultPaths, work: (links: StaffLinks) => T | Promise<T>): Promise<T> {
  const next = queue.then(async () => {
    const raw = await readRaw(paths)
    const links: StaffLinks = { rules: raw.rules.filter(validRule), log: raw.log.filter(validExchange) }
    const out = await work(links)
    await mkdir(paths.cache, { recursive: true })
    const target = file(paths)
    await writeJsonFile(target, { rules: [...links.rules, ...raw.rules.filter(r => !validRule(r))], log: [...raw.log.filter(e => !validExchange(e)), ...links.log].slice(-LOG_KEEP) }, { space: 2 })
    return out
  })
  queue = next.catch(() => undefined)
  return next
}
