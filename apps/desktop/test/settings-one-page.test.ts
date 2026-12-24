import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

const src = (path: string) => readFile(resolve('apps/desktop/src', path), 'utf8')

it('the settings page holds theme, computer use (status, shortcut, decision model), AI account, start fresh and version, and nothing else', async () => {
  const page = await src('renderer/src/views/SettingsView.tsx')
  const body = page.slice(page.indexOf('<DialogHeader'))
  const mounted = [...body.matchAll(/<([A-Z]\w+)[\s/>]/g)].map(match => match[1]).filter(name => !['DialogHeader', 'SettingsGroup', 'SettingsItem', 'Sparkles'].includes(name!))
  expect(mounted).toEqual(['AppearanceSettings', 'VoiceSettings', 'EngineSettings', 'ResetSettings', 'SettingsStatus'])
  expect(page).not.toMatch(/developer/i)
  expect([...body.matchAll(/testId="([\w-]+)"/g)].map(match => match[1])).toEqual(['settings-theme', 'settings-start-fresh', 'settings-about'])
  const voice = await src('renderer/src/components/VoiceSettings.tsx')
  expect([...voice.matchAll(/testId="([\w-]+)"/g)].map(match => match[1])).toEqual(['settings-voice', 'settings-voice-status', 'settings-shortcut'])
  expect([...voice.matchAll(/<([A-Z]\w+)[\s/>]/g)].map(match => match[1]).filter(name => !['SettingsGroup', 'SettingsItem'].includes(name!))).toEqual(['Keys', 'KeyConnection'])
  expect(voice).toContain('provider="hands"')
  for (const gone of ['SettingsNavigation', 'setting-autostart', 'setting-desk-journal', 'audit-open', 'settings-github-backup', 'settings-export-logs', 'uiLanguage', 'semantic', 'settingsUi.saved', 'settingsUi.done', 'dialog-actions', 'ComputerSettings', 'ReviewRulesSettings', 'WorkMapSettings', 'WorkHabitsSettings']) expect(page, gone).not.toContain(gone)
})

it('the AI account section signs in, disconnects, takes a key and tests, with no model picker', async () => {
  const engine = await src('renderer/src/components/EngineSettings.tsx')
  for (const kept of ['brain-${id}-connect', 'brain-${id}-disconnect', 'KeyConnection', 'ai-check-filing', 'AccountProfiles']) expect(engine, kept).toContain(kept)
  for (const gone of ['ModelPicker', 'provider="decision"', 'AccountUsage']) expect(engine, gone).not.toContain(gone)
  const status = await src('renderer/src/components/SettingsStatus.tsx')
  for (const kept of ['settings-version', 'settings-update-check', 'updateInstall']) expect(status, kept).toContain(kept)
  expect(status).not.toMatch(/semantic/i)
  expect(await src('renderer/src/components/AppearanceSettings.tsx')).not.toMatch(/language/i)
})

it('nothing in the window creates, switches, joins or deletes a workspace, and there is no tour', async () => {
  const components = await readdir(resolve('apps/desktop/src/renderer/src/components'))
  expect(components.filter(name => /WorkspaceSwitcher|TourOverlay|SettingsNavigation|ComputerSettings|ReviewRulesSettings|WorkMapSettings|WorkHabitsSettings/.test(name))).toEqual([])
  const preload = await src('preload/index.ts')
  expect(preload).not.toMatch(/workspace:|tourEligible|audit:open|semantic:status|reviewRules:(add|remove)|apps:set|habits:scan|workMap:refresh/)
  expect(components.filter(name => /ActionDialog|GithubConnect|^Palette\./.test(name))).toEqual([])
  expect(preload).not.toMatch(/team:join|github:(connect|openNew)/)
  expect(await src('renderer/src/App.tsx')).not.toMatch(/ActionDialog|GithubConnect|open-github/)
  expect(await src('main/team.ts')).not.toMatch(/'team:join'|'github:(connect|openNew)'/)
  expect(components.filter(name => /^Sidebar|TopBar|WorkspaceMode/.test(name))).toEqual([])
  for (const file of ['renderer/src/list/ListWindow.tsx', 'renderer/src/list/Sheets.tsx', 'renderer/src/views/RoomView.tsx']) expect(await src(file), file).not.toMatch(/workspace|'ws\.|sidebar\./i)
})
