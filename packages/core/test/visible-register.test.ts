import { describe, expect, it } from 'vitest'
import { SPEAK_RULE, roomLine } from '../src/prompt.js'
import { RESULT_TABLE } from '../src/job-ledger.js'
import { assignTool } from '../src/company-tools.js'
import type { VaultPaths } from '../src/vault.js'

const host = {} as Parameters<typeof assignTool>[1]

describe('every text that writes what the person sees sets one register, and the merged result keeps each part on its own row', () => {
  it('the register is named once, on the line that says the room\'s language, and the speak block names no ending', () => {
    expect(roomLine('Korean')).toMatch(/in 해요체 Korean\.$/)
    expect(SPEAK_RULE).not.toMatch(/\p{Script=Hangul}|register/u)
  })

  it('the result rule puts each part on a row of its own with its name, what was found and the source link, in that order', () => {
    const row = RESULT_TABLE.slice(RESULT_TABLE.indexOf('a row per part'))
    const at = ['its name', 'what they found', 'source link'].map(word => row.indexOf(word))
    expect(at.every(one => one > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('assign says the lead leaves the parts alone, a hand-over goes to another teammate and the merged result comes back by itself, so no part is spent on merging', () => {
    const { description } = assignTool({} as VaultPaths, host, () => undefined)
    expect(description).toMatch(/A teammate's work is theirs: hand an ask's parts to teammates or helpers/)
    expect(description).toMatch(/then hands a part's result to another teammate/)
    expect(description).toMatch(/One merged result comes here\./)
  })
})
