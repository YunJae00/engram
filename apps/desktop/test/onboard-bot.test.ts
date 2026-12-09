import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { en } from '../src/renderer/src/i18n.js'
import { ko4 } from '../src/renderer/src/i18n-ko-4.js'

const SRC = join(__dirname, '../src/renderer/src')
const source = readFileSync(join(SRC, 'views/Onboarding.tsx'), 'utf8')

describe('onboarding', () => {
  it('opens on the AI sign-in, step 1 of 2, and makes no bot', () => {
    expect(source).toMatch(/\{step === 1 \? <section className="onboard-ai" data-testid="onboard-step-1">/)
    expect(source).toContain("aria-label={t('onboard.stepOf', { step })}")
    expect(source).toContain('data-testid="onboard-dots" data-step={step}')
    expect(source.match(/<i data-on=\{step === [12] \|\| undefined\} \/>/g)).toHaveLength(2)
    expect(en['onboard.stepOf']).toBe('Step {step} of 2')
    expect(ko4['onboard.stepOf']).toBe('2단계 중 {step}단계')
    expect(existsSync(join(SRC, 'lib/onboardBot.ts'))).toBe(false)
    expect(source).not.toMatch(/botCreate|localStorage|onboardBot/)
  })

  it('has exactly two steps, sign-in then the person\'s name, and saves the trimmed name as personName', () => {
    expect(source).toContain('useState<1 | 2>(1)')
    expect([...source.matchAll(/data-testid="onboard-step-(\d)"/g)].map(match => match[1])).toEqual(['1', '2'])
    expect(source).toMatch(/data-testid="onboard-name"[^>]*maxLength=\{40\}/)
    expect(source).toContain("personName: name.trim() })")
    expect(source).not.toContain('settingsSet({ defaultEngine: \'claude\', personName')
    expect(source).toMatch(/!claudeReady \|\| !name\.trim\(\)\) return/)
  })
})
