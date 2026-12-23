import { mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DESK_SKILL_UNUSED_MS, DESK_SKILLS_CAP, deskSkillKey, deskSkills, type DeskSkillStep } from '../src/desk-skills.js'
import type { VaultPaths } from '../src/vault.js'

const step = (over: Partial<DeskSkillStep>): DeskSkillStep => ({ do: 'press', id: null, name: null, role: null, text: null, reader: null, key: null, app: null, expect: null, ...over })
const filing = [step({ do: 'set', name: 'Amount', role: 'Edit', text: '12000', reader: 'app', expect: { name: 'File', role: 'Button' } }), step({ name: 'File', role: 'Button' })]

async function store(start = Date.parse('2026-12-01T09:00:00Z')) {
  const paths = { cache: join(await mkdtemp(join(tmpdir(), 'engram-desk-skills-')), '.engram') } as VaultPaths
  const clock = { at: start }
  return { paths, clock, skills: deskSkills(paths, () => new Date(clock.at)) }
}

describe('desk skills', () => {
  it('keys by app and the goal folded to one width, one case and single spaces, and nothing looser', () => {
    expect(deskSkillKey('Ledger', '  File the Taxi   receipt ')).toBe(deskSkillKey('Ledger', 'file the taxi receipt'))
    expect(deskSkillKey('Ledger', 'ＦＩＬＥ the taxi receipt')).toBe(deskSkillKey('Ledger', 'file the taxi receipt'))
    expect(deskSkillKey('Ledger', 'file the taxi receipts')).not.toBe(deskSkillKey('Ledger', 'file the taxi receipt'))
    expect(deskSkillKey('Notes', 'file the taxi receipt')).not.toBe(deskSkillKey('Ledger', 'file the taxi receipt'))
    expect(deskSkillKey('ＬＥＤＧＥＲ  ', 'file the taxi receipt')).toBe(deskSkillKey('ledger', 'file the taxi receipt'))
    expect(deskSkillKey('Ledger', 'file the taxi receipt')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('replays only after a second success with the same steps; different steps start over', async () => {
    const { skills } = await store()
    await skills.record('Ledger', 'File the taxi receipt', filing)
    expect(await skills.find('Ledger', 'File the taxi receipt')).toBeUndefined()
    await skills.record('Ledger', 'file the  taxi receipt', filing)
    expect(await skills.find('Ledger', 'File the taxi receipt')).toMatchObject({ ok: 2, failed: 0, promoted: true, steps: filing })
    await skills.record('Ledger', 'File the taxi receipt', [filing[1]!])
    expect(await skills.find('Ledger', 'File the taxi receipt')).toBeUndefined()
  })

  it('a skill that misses twice is dropped; a success in between clears the count', async () => {
    const { skills } = await store()
    await skills.record('Ledger', 'File the taxi receipt', filing)
    await skills.record('Ledger', 'File the taxi receipt', filing)
    await skills.failed('Ledger', 'File the taxi receipt')
    await skills.record('Ledger', 'File the taxi receipt', filing)
    await skills.failed('Ledger', 'File the taxi receipt')
    expect(await skills.find('Ledger', 'File the taxi receipt')).toMatchObject({ failed: 1, promoted: true })
    await skills.failed('Ledger', 'File the taxi receipt')
    expect(await skills.find('Ledger', 'File the taxi receipt')).toBeUndefined()
  })

  it('drops a skill unused for thirty days and keeps the most recently used ones up to the cap', async () => {
    const { skills, clock, paths } = await store()
    await skills.record('Ledger', 'File the taxi receipt', filing)
    await skills.record('Ledger', 'File the taxi receipt', filing)
    clock.at += DESK_SKILL_UNUSED_MS - 1
    expect(await skills.find('Ledger', 'File the taxi receipt')).toBeDefined()
    clock.at += 1
    expect(await skills.find('Ledger', 'File the taxi receipt')).toBeUndefined()
    for (let index = 0; index <= DESK_SKILLS_CAP; index++) { clock.at += 1000; await skills.record('Ledger', `Archive invoice ${index}`, filing) }
    const kept = (JSON.parse(await readFile(join(paths.cache, 'desk-skills.json'), 'utf8')) as { skills: { goal: string }[] }).skills
    expect(kept).toHaveLength(DESK_SKILLS_CAP)
    expect(kept.map(one => one.goal)).not.toContain('Archive invoice 0')
    expect(kept[0]!.goal).toBe(`Archive invoice ${DESK_SKILLS_CAP}`)
  })

  it('an unreadable file is kept aside byte for byte, never silently replaced', async () => {
    const { skills, paths } = await store()
    await mkdir(paths.cache, { recursive: true })
    const broken = '{"skills": [ {"key": '
    await writeFile(join(paths.cache, 'desk-skills.json'), broken)
    expect(await skills.find('Ledger', 'File the taxi receipt')).toBeUndefined()
    await skills.record('Ledger', 'File the taxi receipt', filing)
    const copy = (await readdir(paths.cache)).find(name => name.startsWith('desk-skills.json.corrupt-'))!
    expect(await readFile(join(paths.cache, copy), 'utf8')).toBe(broken)
  })
})
