import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { DeskAction } from './desk-plan.js'
import { changeRecordFile, readRecordFile } from './record-file.js'
import type { VaultPaths } from './vault.js'

export type DeskSkillStep = DeskAction & { expect: { name: string; role: string } | null }

export interface DeskSkill {
  key: string
  app: string
  goal: string
  steps: DeskSkillStep[]
  ok: number
  failed: number
  promoted: boolean
  usedAt: string
  madeAt: string
}

export interface DeskSkills {
  find(app: string, goal: string): Promise<DeskSkill | undefined>
  record(app: string, goal: string, steps: DeskSkillStep[]): Promise<void>
  failed(app: string, goal: string): Promise<void>
}

export const DESK_SKILLS_CAP = 200
export const DESK_SKILL_UNUSED_MS = 30 * 86_400_000
const FAILURES = 2
const FIELD = 'skills'

export const fold = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
export const deskSkillKey = (app: string, goal: string): string =>
  createHash('sha256').update(`${fold(app)}\0${fold(goal)}`).digest('hex')

const isSkill = (one: unknown): one is DeskSkill => {
  if (!one || typeof one !== 'object') return false
  const skill = one as Record<string, unknown>
  return typeof skill['key'] === 'string' && typeof skill['app'] === 'string' && typeof skill['goal'] === 'string'
    && Array.isArray(skill['steps']) && skill['steps'].every(step => !!step && typeof step === 'object' && typeof (step as Record<string, unknown>)['do'] === 'string')
    && Number.isInteger(skill['ok']) && Number.isInteger(skill['failed']) && typeof skill['promoted'] === 'boolean'
    && typeof skill['usedAt'] === 'string' && Number.isFinite(Date.parse(skill['usedAt'])) && typeof skill['madeAt'] === 'string'
}

const kept = (records: unknown[], now: Date): DeskSkill[] => records.filter(isSkill)
  .filter(skill => skill.failed < FAILURES && now.getTime() - Date.parse(skill.usedAt) < DESK_SKILL_UNUSED_MS)
  .sort((a, b) => Date.parse(b.usedAt) - Date.parse(a.usedAt))
  .slice(0, DESK_SKILLS_CAP)

export function deskSkills(paths: VaultPaths, now = (): Date => new Date()): DeskSkills {
  const file = join(paths.cache, 'desk-skills.json')
  const change = (work: (skills: DeskSkill[], at: Date) => DeskSkill[]): Promise<void> => changeRecordFile(file, FIELD, stored => {
    const at = now()
    stored.records.splice(0, stored.records.length, ...kept(work(kept(stored.records, at), at), at))
  })
  return {
    async find(app, goal) {
      const key = deskSkillKey(app, goal)
      return kept((await readRecordFile(file, FIELD)).records, now()).find(skill => skill.key === key && skill.promoted)
    },
    record: (app, goal, steps) => change((skills, at) => {
      const key = deskSkillKey(app, goal), earlier = skills.find(skill => skill.key === key)
      const skill: DeskSkill = earlier && JSON.stringify(earlier.steps) === JSON.stringify(steps)
        ? { ...earlier, ok: earlier.ok + 1, failed: 0, promoted: true, usedAt: at.toISOString() }
        : { key, app, goal, steps, ok: 1, failed: 0, promoted: false, usedAt: at.toISOString(), madeAt: at.toISOString() }
      return [skill, ...skills.filter(one => one.key !== key)]
    }),
    failed: (app, goal) => change(skills => {
      const key = deskSkillKey(app, goal)
      return skills.map(skill => skill.key === key ? { ...skill, failed: skill.failed + 1 } : skill)
    }),
  }
}
