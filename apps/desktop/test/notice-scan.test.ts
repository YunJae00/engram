import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { en } from '../src/renderer/src/i18n'

type Why = 'caused' | 'actionable'
const NOTICES: Record<string, [Why, string]> = {
  'banner.loginExpired': ['actionable', 'the person signs in again'],
  'banner.quota': ['actionable', 'the person waits or picks another AI'],
  'banner.offline': ['actionable', 'the person checks the connection'],
  'banner.login': ['actionable', 'the button that opens sign-in'],
  'banner.check': ['actionable', 'the button that opens AI sign-in in Settings'],
  'banner.updateReady': ['actionable', 'the update is ready to install'],
  'banner.updateAvailable': ['actionable', 'the update can be fetched by hand'],
  'banner.updateRestart': ['actionable', 'the button that installs the update'],
  'banner.updateDownload': ['actionable', 'the button that opens the download'],
  'toast.routineDone': ['caused', 'a routine the person set up finished'],
  'toast.routineDoneReview': ['caused', 'a routine the person set up finished and left something to read'],
  'toast.routineFailed': ['caused', 'a routine the person set up or started did not run'],
  'toast.settingsFailed': ['caused', 'a setting the person just changed was not saved'],
  'setup.ai': ['caused', 'first setup the person just finished: the bar says its step'],
  'setup.map': ['caused', 'first setup: the bar says its step'],
  'setup.filing': ['caused', 'first setup: the bar says what it is reading'],
  'setup.done': ['caused', 'first setup: the bar says it ended'],
  'setup.background': ['actionable', 'the button that lets first setup go on behind'],
  'setup.pauseLimit': ['actionable', 'the person waits for the usage limit'],
  'setup.pauseSignIn': ['actionable', 'the person signs in again'],
  'setup.helper': ['caused', 'the person pressed the voice button and app control is missing'],
  'setup.oldSystem': ['caused', 'the person pressed the voice button on a system without voice'],
  'setup.microphone': ['actionable', 'the person allows the microphone'],
  'setup.accessibility': ['actionable', 'the person turns the permission on'],
  'setup.screenRecording': ['actionable', 'the person turns the permission on'],
  'setup.inputMonitoring': ['actionable', 'the person turns the permission on'],
  'setup.speech': ['caused', 'the person pressed the mic and the recognizer is fetched once'],
  'setup.fetching': ['caused', 'the fetch the person started, with its percentage'],
  'setup.openSettings': ['actionable', 'the button that opens the system pane'],
  'tray.note': ['actionable', 'said once: the app stays on after its window closes, and how to quit'],
}

const SRC = join(__dirname, '..', 'src')
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && !/^i18n/.test(entry.name) ? [join(dir, entry.name)] : [])
const source = files(SRC).map(file => readFileSync(file, 'utf8')).join('\n')
const shown = (keys: readonly string[], code: string): string[] => keys.filter(key => /^(toast|banner|setup)\.|^tray\.note$/.test(key) && (key.startsWith('setup.') || code.includes(`'${key}'`)))
const unstated = (keys: readonly string[], stated: Record<string, [Why, string]>): string[] => keys.filter(key => !stated[key]?.[1].trim())

it('every toast, banner and setup line the app can show states why it exists: the person caused it or can act on it', () => {
  const keys = shown(Object.keys(en), source)
  expect(unstated(keys, NOTICES)).toEqual([])
  expect(Object.keys(NOTICES).filter(key => !keys.includes(key))).toEqual([])
})

it('a notice with no reason fails the scan, and so does one whose reason is empty', () => {
  const keys = shown([...Object.keys(en), 'toast.indexRebuilt', 'banner.cacheWarm'], `${source}\nt('toast.indexRebuilt')\nt('banner.cacheWarm')`)
  expect(unstated(keys, { ...NOTICES, 'banner.cacheWarm': ['caused', ' '] })).toEqual(['toast.indexRebuilt', 'banner.cacheWarm'])
})

it('the notices about the app\'s own insides are gone from the catalog and from the code', () => {
  for (const gone of ['toast.semanticError', 'toast.mcpConnected', 'toast.absorbed', 'toast.deskJournalNotice', 'banner.notResponding', 'setup.pauseOutage', 'setup.pauseSilent', 'setup.pauseSome', 'settings.updateError']) {
    expect(en, gone).not.toHaveProperty([gone])
    expect(source, gone).not.toContain(gone)
  }
  expect(source).not.toContain('semantic:error')
  expect(source).not.toContain('mcp:autoconnected')
})
