import { useEffect, useState, type ReactNode } from 'react'
import type { BotProfile, ProfileRoutine } from 'core'
import { api } from '../api.js'
import { t, uiLocale, type StringKey } from '../i18n.js'
import { rowTime } from './time.js'

const SUNDAY = new Date(2000, 0, 2)
const clock = (hour: number, minute: number) => new Date(2000, 0, 1, hour, minute).toLocaleTimeString(uiLocale(), { hour: 'numeric', minute: '2-digit' })
const weekday = (day: number) => new Date(SUNDAY.getFullYear(), SUNDAY.getMonth(), SUNDAY.getDate() + day).toLocaleDateString(uiLocale(), { weekday: 'short' })
const RUN: Record<NonNullable<ProfileRoutine['last']>['state'], StringKey> = { started: 'profile.runStarted', done: 'profile.runDone', failed: 'profile.runFailed', stopped: 'profile.runStopped', missed: 'profile.runMissed', capped: 'profile.runCapped' }

export function routineWhen(routine: ProfileRoutine): string {
  const at = routine.schedule
  if (!at) return t('profile.whenNew')
  const time = clock(at.hour, at.minute)
  if (at.on) return t('profile.once', { date: new Date(`${at.on}T00:00`).toLocaleDateString(uiLocale(), { month: 'long', day: 'numeric' }), time })
  const days = [...at.days].sort((a, b) => a - b)
  const when = days.length === 7 ? t('profile.daily', { time }) : days.join() === '1,2,3,4,5' ? t('profile.weekdays', { time }) : t('profile.days', { days: days.map(weekday).join(', '), time })
  return at.every ? t('profile.every', { when, n: at.every }) : when
}

export function routineState(routine: ProfileRoutine): string {
  return [...routine.paused ? [t('profile.paused')] : [], ...routine.last ? [t('profile.last', { time: rowTime(routine.last.at), state: t(RUN[routine.last.state]) })] : []].join(' · ')
}

function Part({ heading, none, testId, children }: { heading: StringKey; none: boolean; testId: string; children: ReactNode }) {
  return <section className="known" data-testid={testId}>
    <h3>{t(heading)}</h3>
    {none ? <p className="known-none">{t('profile.none')}</p> : <ul>{children}</ul>}
  </section>
}

export function BotAbout({ id }: { id: string }) {
  const [about, setAbout] = useState<BotProfile | null>(null)
  useEffect(() => { void api.botProfile(id).then(setAbout, () => setAbout(null)) }, [id])
  if (!about) return null
  return <>
    <Part heading="profile.facts" none={!about.facts.length} testId="profile-facts">{about.facts.map(fact => <li key={fact}>{fact}</li>)}</Part>
    <Part heading="profile.routines" none={!about.routines.length} testId="profile-routines">{about.routines.map((routine, at) => {
      const state = routineState(routine)
      return <li key={at} data-paused={routine.paused || undefined}><span>{routine.what}</span><span className="shared-note">{[routineWhen(routine), ...state ? [state] : []].join(' · ')}</span></li>
    })}</Part>
    <Part heading="profile.files" none={!about.files.length} testId="profile-files">{about.files.map(file => <li key={file.href}>
      <button type="button" className="profile-file" onClick={() => window.dispatchEvent(new CustomEvent('engram:open-artifact', { detail: file.href }))}>{file.name}</button>
    </li>)}</Part>
  </>
}
