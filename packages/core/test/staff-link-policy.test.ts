import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addressable, changeLinks, linkDecision, readLinks, LINK_PER_DAY, LINK_PER_HOUR, type LinkExchange, type LinkRule, type Mate } from '../src/staff-link-policy.js'
import { initVault } from '../src/vault.js'
import { tmpVaultRoot } from './helpers.js'

const baker: Mate = { id: 'b-baker', name: 'Baker', role: 'bread maker' }
const courier: Mate = { id: 'b-courier', name: 'Courier', role: 'delivery runner' }
const florist: Mate = { id: 'b-florist', name: 'Florist', role: 'delivery runner' }
const roster = [baker, courier, florist]
const asker = (mate: Mate, more: { hop?: number; path?: string[] } = {}) => ({ id: mate.id, hop: more.hop ?? 0, path: more.path ?? [mate.id] })
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, 6 + day, hour, minute)
const sent = (from: Mate, to: Mate, when: Date): LinkExchange => ({ at: when.toISOString(), from: from.id, to: to.id, outcome: 'delivered' })
const reason = (rules: LinkRule[], from: Mate, to: Mate, when = at(1, 10), log: LinkExchange[] = [], more = {}) => { const d = linkDecision(rules, roster, log, asker(from, more), to.id, when); return d.ok ? 'ok' : d.reason }

describe('staff link decisions', () => {
  it('with no rule naming a bot it may ask any other bot, and a rule for it becomes its allow-list', () => {
    expect(reason([], baker, courier)).toBe('ok')
    expect(addressable([], roster, [], asker(baker))).toEqual([courier, florist])
    expect(addressable([{ from: baker.id, to: florist.id }], roster, [], asker(baker))).toEqual([florist])
    expect(addressable([{ from: baker.id, to: florist.id }], roster, [], asker(courier))).toEqual([baker, florist])
  })

  it('a rule by teammate and a rule by role allow exactly their direction', () => {
    const byMate: LinkRule[] = [{ from: baker.id, to: courier.id }]
    expect(reason(byMate, baker, courier)).toBe('ok')
    expect(reason(byMate, courier, baker)).toBe('ok')
    expect(reason([...byMate, { from: courier.id, to: florist.id }], courier, baker)).toBe('no rule')
    expect(reason(byMate, baker, florist)).toBe('no rule')
    const byRole: LinkRule[] = [{ from: 'bread maker', to: 'delivery runner' }]
    expect(reason(byRole, baker, courier)).toBe('ok')
    expect(reason(byRole, baker, florist)).toBe('ok')
    expect(reason(byRole, florist, baker)).toBe('ok')
    expect(reason([...byRole, { from: 'delivery runner', to: 'delivery runner' }], florist, baker)).toBe('no rule')
  })

  it('days and hours allow inside and refuse outside, at both edges', () => {
    const rule: LinkRule[] = [{ from: baker.id, to: courier.id, days: [1, 2], hours: { from: 9, to: 18 } }]
    expect(at(1, 9).getDay()).toBe(1)
    expect(reason(rule, baker, courier, at(1, 9))).toBe('ok')
    expect(reason(rule, baker, courier, at(1, 8, 59))).toBe('outside hours')
    expect(reason(rule, baker, courier, at(2, 17, 59))).toBe('ok')
    expect(reason(rule, baker, courier, at(2, 18))).toBe('outside hours')
    expect(reason(rule, baker, courier, at(0, 10))).toBe('outside days')
    expect(reason(rule, baker, courier, at(3, 10))).toBe('outside days')
    const night: LinkRule[] = [{ from: baker.id, to: courier.id, hours: { from: 22, to: 6 } }]
    expect(reason(night, baker, courier, at(1, 23))).toBe('ok')
    expect(reason(night, baker, courier, at(1, 5, 59))).toBe('ok')
    expect(reason(night, baker, courier, at(1, 6))).toBe('outside hours')
  })

  it('the seventh message of a pair in an hour and the forty-first of the day are refused, counted from the log', () => {
    const rule: LinkRule[] = [{ from: baker.id, to: courier.id }, { from: 'delivery runner', to: 'bread maker' }]
    const now = at(1, 15)
    const six = Array.from({ length: LINK_PER_HOUR }, (_, i) => sent(baker, courier, new Date(now.getTime() - (i + 1) * 60_000)))
    expect(reason(rule, baker, courier, now, six.slice(1))).toBe('ok')
    expect(reason(rule, baker, courier, now, six)).toBe('pair-limit')
    expect(reason(rule, baker, courier, now, [...six.slice(1), { ...six[0]!, outcome: 'blocked', reason: 'no rule' }])).toBe('ok')
    expect(reason(rule, baker, courier, new Date(now.getTime() + 3_600_000), six)).toBe('ok')
    expect(reason([{ from: baker.id, to: courier.id, perHour: 2 }], baker, courier, now, six.slice(0, 2))).toBe('pair-limit')
    expect(reason(rule, baker, courier, now, six.map(one => ({ ...one, split: true as const })))).toBe('ok')
    const day = Array.from({ length: LINK_PER_DAY }, (_, i) => sent(i % 2 ? courier : florist, baker, new Date(at(1, 0, 1).getTime() + i * 60_000)))
    expect(reason(rule, baker, courier, now, day.slice(1))).toBe('ok')
    expect(reason(rule, baker, courier, now, day)).toBe('daily-limit')
    expect(reason(rule, baker, courier, at(2, 0, 1), day)).toBe('ok')
  })

  it('refuses a removed or unknown target, oneself, the one who asked, and a part that was itself asked', () => {
    const open: LinkRule[] = [{ from: 'bread maker', to: 'bread maker' }, { from: baker.id, to: courier.id }, { from: courier.id, to: baker.id }]
    expect(linkDecision(open, [baker], [], asker(baker), courier.id, at(1, 10))).toEqual({ ok: false, reason: 'target-gone' })
    expect(linkDecision(open, roster, [], asker(baker), 'nobody', at(1, 10))).toEqual({ ok: false, reason: 'target-gone' })
    expect(reason(open, baker, baker)).toBe('self')
    expect(reason(open, courier, baker, at(1, 10), [], { hop: 1, path: [baker.id, courier.id] })).toBe('loop')
    expect(reason(open, florist, baker, at(1, 10), [], { hop: 2, path: [baker.id, courier.id, florist.id] })).toBe('loop')
    expect(reason(open, baker, courier, at(1, 10), [], { hop: 2 })).toBe('hop')
    expect(reason(open, baker, courier, at(1, 10), [], { hop: 1 })).toBe('ok')
  })

  it('the addressable list is exactly the targets the decision allows, for generated rule sets', () => {
    let seed = 7
    const next = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const ends = [...roster.map(m => m.id), 'bread maker', 'delivery runner', 'nobody']
    for (let round = 0; round < 300; round++) {
      const rules: LinkRule[] = Array.from({ length: next(5) }, () => ({ from: ends[next(ends.length)]!, to: ends[next(ends.length)]!, ...(next(2) ? { days: [next(7)] } : {}), ...(next(2) ? { hours: { from: next(12), to: 12 + next(12) } } : {}), ...(next(2) ? { perHour: 1 + next(2) } : {}) }))
      const when = at(next(7), next(24), next(60))
      const log = Array.from({ length: next(4) }, () => sent(roster[next(3)]!, roster[next(3)]!, new Date(when.getTime() - next(90) * 60_000)))
      for (const from of roster) for (const hop of [0, 2]) {
        const who = { id: from.id, hop, path: [from.id] }
        expect(addressable(rules, roster, log, who, when).map(m => m.id)).toEqual(roster.filter(m => linkDecision(rules, roster, log, who, m.id, when).ok).map(m => m.id))
      }
    }
  })

  it('takes the asking rule when two rules both allow a message', () => {
    const d = linkDecision([{ from: baker.id, to: courier.id }, { from: 'bread maker', to: courier.id, approve: true }], roster, [], asker(baker), courier.id, at(1, 10))
    expect(d).toEqual({ ok: true, rule: { from: 'bread maker', to: courier.id, approve: true } })
  })
})

describe('staff links file', () => {
  it('reads a missing file as no rules, keeps what it cannot read, and refuses a file that is not JSON', async () => {
    const paths = await initVault(await tmpVaultRoot('staff-links'), { git: false })
    expect(await readLinks(paths)).toEqual({ rules: [], log: [] })
    await mkdir(paths.cache, { recursive: true })
    const odd = { from: 'x', to: 'y', days: [9] }
    await writeFile(join(paths.cache, 'staff-links.json'), JSON.stringify({ rules: [{ from: baker.id, to: courier.id }, odd], log: [{ at: 'never' }] }))
    expect(await readLinks(paths)).toEqual({ rules: [{ from: baker.id, to: courier.id }], log: [] })
    await changeLinks(paths, links => { links.log.push(sent(baker, courier, at(1, 10))) })
    const raw = JSON.parse(await readFile(join(paths.cache, 'staff-links.json'), 'utf8'))
    expect(raw.rules).toEqual([{ from: baker.id, to: courier.id }, odd])
    expect(raw.log).toEqual([{ at: 'never' }, sent(baker, courier, at(1, 10))])
    await writeFile(join(paths.cache, 'staff-links.json'), 'not json')
    await expect(readLinks(paths)).rejects.toThrow()
    await expect(changeLinks(paths, () => undefined)).rejects.toThrow()
    expect(await readFile(join(paths.cache, 'staff-links.json'), 'utf8')).toBe('not json')
  })
})
