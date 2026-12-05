import { describe, expect, it } from 'vitest'
import { appLabels, usedApps, type ActivityStep } from '../src/app-use.js'

const at = (day: number, minute: number) => new Date(Date.UTC(2026, 9, day, 1, minute)).toISOString()
const span = (app: string, title: string, day: number, from: number, to: number): ActivityStep => ({ app, title, start: at(day, from), end: at(day, to) })

const job = (day: number, offset = 0): ActivityStep[] => [
  span('chat', `Issue ${day} | Team chat`, day, offset, offset + 3),
  span('sheet', `issues.xlsx - Sheets`, day, offset + 3, offset + 10),
  span('assistant', 'Assistant', day, offset + 10, offset + 25),
  span('browser', `Deploy #${day} - Browser`, day, offset + 25, offset + 35),
  span('chat', `Issue ${day} | Team chat`, day, offset + 35, offset + 37),
]
describe('apps in use', () => {
  it('names apps by the title tail most of their windows share', () => {
    const labels = appLabels([...job(1), span('assistant', 'Assistant - Chat about x', 1, 50, 51)])
    expect(labels.get('sheet')).toBe('Sheets')
    expect(labels.get('chat')).toBe('Team chat')
    expect(labels.get('assistant')).toBe('assistant')
  })

  it('ranks used apps by time and counts the days they were used', () => {
    const apps = usedApps([...job(1), ...job(2)])
    expect(apps[0]).toMatchObject({ app: 'assistant', days: 2 })
    expect(apps.find(app => app.app === 'sheet')?.label).toBe('Sheets')
  })
})

describe('what is not an app', () => {
  it('leaves out windows with no title and names a bare-titled app by its title', () => {
    const spans = [span('locked', '', 1, 0, 30), span('mailapp', 'Mail', 1, 30, 40), span('mailapp', 'Mail', 1, 40, 50)]
    expect(usedApps(spans).map(app => app.label)).toEqual(['Mail'])
  })

  it('leaves out the lock screen and drops the "?" a narrow title read left in a name', () => {
    const spans = [span('LockApp', 'Windows Lock Screen', 1, 0, 30), span('msedge', 'Sheet - Work - Microsoft? Edge', 1, 30, 40)]
    expect(usedApps(spans).map(app => app.label)).toEqual(['Microsoft Edge'])
  })
})
