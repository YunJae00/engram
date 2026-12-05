import { describe, expect, it } from 'vitest'
import { HANDED_BACK, QUICK_BASE, SPEAK_RULE } from '../src/prompt.js'
import { assignTool } from '../src/company-tools.js'
import type { VaultPaths } from '../src/vault.js'

const host = {} as Parameters<typeof assignTool>[1]

describe('every text that writes what the person sees sets one register, and the merged result keeps each part on its own row', () => {
  it('the first line and the lead both name the -요 ending and rule out the -습니다 ending for Korean', () => {
    for (const text of [QUICK_BASE, SPEAK_RULE]) {
      expect(text).toMatch(/in Korean[^)]*-요[^)]*never -습니다/)
    }
  })

  it('the result rule puts each part on a row of its own with the teammate, what that teammate found and the source link, in that order', () => {
    const row = HANDED_BACK.slice(HANDED_BACK.indexOf('a row per part'))
    const at = ['teammate', 'what they found', 'source link'].map(word => row.indexOf(word))
    expect(at.every(one => one > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('assign says the lead leaves the parts alone, a hand-over goes to another teammate and the merged result comes back by itself, so no part is spent on merging', () => {
    const { description } = assignTool({} as VaultPaths, host, () => undefined)
    expect(description).toMatch(/leave its parts to it/)
    expect(description).toMatch(/then hands a part's result to another teammate/)
    expect(description).toMatch(/One merged result comes here\./)
  })
})
