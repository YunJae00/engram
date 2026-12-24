import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { VIEW_LINES } from '../../../packages/core/src/jobs/librarian.js'
import type { EngramEvent } from '../src/shared/types.js'
import { en, followSettings, resolveUiLanguage, t, uiLocale } from '../src/renderer/src/i18n'
import { ko } from '../src/renderer/src/i18n-ko'
import { ko1 } from '../src/renderer/src/i18n-ko-1'
import { ko2 } from '../src/renderer/src/i18n-ko-2'
import { ko3 } from '../src/renderer/src/i18n-ko-3'
import { ko4 } from '../src/renderer/src/i18n-ko-4'
import { threadT } from '../src/renderer/src/lib/threadLang'
import { KO } from '../src/renderer/src/lib/threadLangKo'

const listed = JSON.parse(readFileSync(new URL('../../../scripts/product-names.json', import.meta.url), 'utf8')) as { hard: string[]; retired: string[]; pinned: Record<string, unknown> }
const PRODUCT_NAMES = new RegExp([...listed.hard, ...Object.keys(listed.pinned)].join('|'), 'i')
const OLD_KO_NAMES = new RegExp([...listed.retired, '코멧', '사서'].join('|'), 'i')

const fixture = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.root } }))
import { loadSettings } from '../src/main/settings.js'

const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
type Bridge = Parameters<typeof followSettings>[0]

function fakeBridge(initial: unknown) {
  let listener: (event: EngramEvent) => void = () => undefined
  let release: (value: unknown) => void = () => undefined
  const read = new Promise(done => { release = done })
  return {
    bridge: {
      onEvent: (next: (event: EngramEvent) => void) => { listener = next; return () => undefined },
      settingsGet: () => read.then(() => ({ uiLanguage: initial })),
    } as unknown as Bridge,
    emit: (uiLanguage: unknown) => listener({ type: 'settings:changed', settings: { uiLanguage } } as unknown as EngramEvent),
    release: () => release(undefined),
  }
}

describe('i18n', () => {
  it('every heading the librarian writes into a note or view has a Korean catalog entry', () => {
    for (const key of Object.keys(VIEW_LINES)) {
      const value = ko[`views.${key}` as keyof typeof ko]
      expect(value, key).toMatch(/[가-힣]/)
      expect(value, key).not.toMatch(/[A-Za-z]/)
    }
  })

  it('ko and en have identical keys and placeholders', () => {
    const partKeys = [...Object.keys(ko1), ...Object.keys(ko2), ...Object.keys(ko3), ...Object.keys(ko4)]
    expect(new Set(partKeys).size).toBe(partKeys.length)
    expect(partKeys.sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort())
    for (const key of Object.keys(en) as (keyof typeof en)[]) expect(placeholders(ko[key]), key).toEqual(placeholders(en[key]))
    expect(ko['mission.new']).toMatch(/[가-힣]/)
    expect(ko['help.shortcutsTitle']).not.toBe(en['help.shortcutsTitle'])
  })

  it('the tour speaks the product language: bots, with no listed product name or a librarian', () => {
    const tour = (Object.keys(en) as (keyof typeof en)[]).filter(key => key.startsWith('tour.'))
    expect(tour.length).toBeGreaterThan(8)
    for (const key of tour) {
      expect(ko[key], key).not.toMatch(OLD_KO_NAMES)
      expect(ko[key], key).not.toContain('두뇌')
      expect(en[key], key).not.toMatch(PRODUCT_NAMES)
      expect(en[key], key).not.toMatch(/librarian|brain/i)
    }
    expect(ko['tour.botsTitle']).toContain('봇')
    expect(en['tour.botsTitle']).toContain('Bots')
  })

  it('copy in use says bot and memory, with no listed product name or librarian', () => {
    const live = ['bots.new', 'bots.untitled', 'settingsUi.voice', 'settingsUi.hintHands', 'settingsUi.rememberSessions', 'settingsUi.filingHint', 'settingsUi.learnNoteLong', 'topbar.tabBots', 'sidebar.routineBot', 'sidebar.botsMode', 'routines.empty', 'digest.empty', 'sheet.unlinkTitle', 'review.empty', 'inbox.title', 'empty.capture', 'banner.notResponding', 'banner.loginExpired', 'banner.offline'] as const
    for (const key of live) {
      expect(ko[key], key).not.toMatch(OLD_KO_NAMES)
      expect(en[key], key).not.toMatch(PRODUCT_NAMES)
      expect(en[key], key).not.toMatch(/librarian/i)
    }
    expect(ko['bots.untitled']).toBe('새 봇')
    expect(en['bots.untitled']).toBe('New bot')
    expect(ko['settingsUi.voice']).toBe('어디서나 말로 시키기')
    expect(ko['settingsUi.filingHint']).toBe('보관한 내용을 기억으로 정리해요.')
  })

  it('Korean settings never name a product', () => {
    for (const key of (Object.keys(en) as (keyof typeof en)[]).filter(key => key.startsWith('settingsUi.'))) expect(ko[key], key).not.toMatch(PRODUCT_NAMES)
  })

  it('system ko-KR→ko, en-US→en, ja-JP→ko, default is system', () => {
    expect(resolveUiLanguage('system', 'ko-KR')).toBe('ko')
    expect(resolveUiLanguage('system', 'en-US')).toBe('en')
    expect(resolveUiLanguage('system', 'ja-JP')).toBe('ko')
    expect(resolveUiLanguage(undefined, 'en')).toBe('en')
    expect(resolveUiLanguage('fr', 'en-GB')).toBe('en')
    expect(resolveUiLanguage('system', 'eng')).toBe('ko')
    expect(resolveUiLanguage('ko', 'en-US')).toBe('ko')
    expect(resolveUiLanguage('en', 'ko-KR')).toBe('en')
    expect(t('mission.new')).toBe(en['mission.new'])
    expect(uiLocale()).toBe('en-US')
  })

  it('saved uiLanguage reaches t', async () => {
    const saved = fakeBridge('en')
    const loading = followSettings(saved.bridge)
    saved.release()
    await loading
    expect(t('mission.new')).toBe(en['mission.new'])
    expect(uiLocale()).toBe('en-US')
    saved.emit('ko')
    expect(t('mission.panels', { count: 3 })).toBe(ko['mission.panels'].replace('{count}', '3'))
    expect(uiLocale()).toBe('ko-KR')
    saved.emit('bogus')
    expect(t('mission.new')).toBe(en['mission.new'])
    expect(uiLocale()).toBe('en-US')

    const racing = fakeBridge('en')
    const pending = followSettings(racing.bridge)
    racing.emit('ko')
    racing.release()
    await pending
    expect(t('mission.new')).toBe(ko['mission.new'])
    racing.emit('en')
    expect(t('mission.new')).toBe(en['mission.new'])
    racing.emit('ko')

    const failing = { onEvent: () => () => undefined, settingsGet: vi.fn().mockRejectedValue(new Error('gone')) }
    await followSettings(failing as unknown as Bridge)
    expect(uiLocale()).toBe('ko-KR')
    await followSettings({ settingsGet: () => undefined } as unknown as Bridge)
    expect(uiLocale()).toBe('ko-KR')
  })

  it('saved uiLanguage reaches t through main settings defaults and validation', async () => {
    await mkdir(resolve('tmp'), { recursive: true })
    fixture.root = await mkdtemp(resolve('tmp/settings-ui-language-'))
    try {
      expect((await loadSettings()).uiLanguage).toBe('system')
      const file = resolve(fixture.root, 'settings.json')
      await writeFile(file, JSON.stringify({ uiLanguage: 'ko', theme: 'dark' }))
      expect(await loadSettings()).toMatchObject({ uiLanguage: 'ko', theme: 'dark' })
      await writeFile(file, JSON.stringify({ uiLanguage: 'ja' }))
      expect((await loadSettings()).uiLanguage).toBe('system')
      await writeFile(file, JSON.stringify({ theme: 'light' }))
      expect((await loadSettings()).uiLanguage).toBe('system')
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  })

  it('conversation labels follow the conversation language', async () => {
    const saved = fakeBridge('ko')
    const loading = followSettings(saved.bridge)
    saved.release()
    await loading
    expect(t('press.askHint')).toBe(ko['press.askHint'])
    expect(threadT('en')('press.askHint')).toBe(en['press.askHint'])
    expect(threadT('en')('bots.thinking')).toBe(en['bots.thinking'])
    expect(threadT('en')('bots.stepSearchWeb', { arg: 'q' })).toBe(en['bots.stepSearchWeb'].replace('{arg}', 'q'))
    expect(threadT('en')('mission.panels', { count: 2 })).toBe(en['mission.panels'].replace('{count}', '2'))
    saved.emit('en')
    expect(t('press.askHint')).toBe(en['press.askHint'])
    expect(KO['press.askHint']).toBeUndefined()
    expect(KO['mission.panels']).toBeUndefined()
    expect(threadT('ko')('press.askHint')).toBe(ko['press.askHint'])
    expect(threadT('ko')('mission.panels', { count: 2 })).toBe(ko['mission.panels'].replace('{count}', '2'))
    expect(threadT('ko')('bots.thinking')).toBe(KO['bots.thinking'])
    expect(threadT('ko')('bots.stepSearchWeb', { arg: 'q' })).toBe(KO['bots.stepSearchWeb']!.replace('{arg}', 'q'))
  })
})
