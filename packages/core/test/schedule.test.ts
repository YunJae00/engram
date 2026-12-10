import { afterEach, describe, expect, it } from 'vitest'
import { isSchedule, keptAt, lateLine, nextDue, owed, scheduledTurn } from '../src/schedule.js'
import { scheduleFrom } from '../src/schedule-tools.js'

const at = (y: number, m: number, d: number, h: number, min = 0): Date => new Date(y, m - 1, d, h, min)
const iso = (y: number, m: number, d: number, h: number, min = 0): string => at(y, m, d, h, min).toISOString()

describe('guessSchedule', () => {
  it('recognises a well-formed schedule', () => {
    expect(isSchedule({ days: [1, 2], hour: 9, minute: 0 })).toBe(true)
    expect(isSchedule({ days: [7], hour: 9, minute: 0 })).toBe(false)
    expect(isSchedule({ days: [1], hour: 9, minute: 15 })).toBe(true)
    expect(isSchedule({ days: [1], hour: 9, minute: 60 })).toBe(false)
    expect(isSchedule({ days: [], hour: 9, minute: 0, on: '2026-10-20' })).toBe(true)
    expect(isSchedule({ days: [], hour: 9, minute: 0, on: 'tomorrow' })).toBe(false)
    expect(isSchedule({ days: [], hour: 9, minute: 0, on: '2026-02-30' })).toBe(false)
    expect(isSchedule({ days: 'mon', hour: 9, minute: 0 })).toBe(false)
  })
})

describe('owed', () => {
  const flour = { days: [1, 2, 3, 4, 5], hour: 7, minute: 40 }
  it('a weekday 07:40 flour order last started on Monday and looked at on Thursday afternoon is owed once for Thursday, with Tuesday and Wednesday passed over', () => {
    const found = owed(flour, iso(2026, 12, 7, 7, 41), at(2026, 12, 10, 13, 5))
    expect(found).toEqual({ due: at(2026, 12, 10, 7, 40), missed: [at(2026, 12, 8, 7, 40), at(2026, 12, 9, 7, 40)] })
    expect(owed(flour, iso(2026, 12, 10, 13, 5), at(2026, 12, 10, 13, 6))).toBeUndefined()
  })

  it('a daily 15:00 stock count kept at 16:10 is not owed that day and is owed at 15:00 the next', () => {
    const count = { days: [0, 1, 2, 3, 4, 5, 6], hour: 15, minute: 0 }
    expect(owed(count, iso(2026, 12, 3, 16, 10), at(2026, 12, 3, 16, 11))).toBeUndefined()
    expect(owed(count, iso(2026, 12, 3, 16, 10), at(2026, 12, 4, 14, 59))).toBeUndefined()
    expect(owed(count, iso(2026, 12, 3, 16, 10), at(2026, 12, 4, 15, 0))).toEqual({ due: at(2026, 12, 4, 15, 0), missed: [] })
  })

  it('a one-time reminder for yesterday evening is owed today, however late, and nothing is owed without a baseline', () => {
    const once = { days: [], hour: 18, minute: 30, on: '2026-12-03' }
    expect(owed(once, iso(2026, 12, 1, 9), at(2026, 12, 4, 10))).toEqual({ due: at(2026, 12, 3, 18, 30), missed: [] })
    expect(owed(once, iso(2026, 12, 1, 9), at(2027, 6, 4, 10))).toEqual({ due: at(2026, 12, 3, 18, 30), missed: [] })
    expect(owed(once, iso(2026, 12, 3, 18, 31), at(2026, 12, 4, 10))).toBeUndefined()
    expect(owed(once, undefined, at(2026, 12, 4, 10))).toBeUndefined()
  })

  it('counts passed-over times back at most 31 days', () => {
    const found = owed({ days: [0, 1, 2, 3, 4, 5, 6], hour: 6, minute: 0 }, iso(2026, 6, 1, 6), at(2026, 12, 10, 12))
    expect(found?.due).toEqual(at(2026, 12, 10, 6))
    expect(found?.missed).toHaveLength(30)
  })

  it('a repeat by minutes is due once the minutes have gone by on a listed day, across a midnight and a three-hour gap', () => {
    const quarter = { days: [1, 2, 3, 4, 5], hour: 9, minute: 0, every: 15 }
    expect(owed(quarter, iso(2026, 12, 7, 8, 0), at(2026, 12, 7, 8, 59))).toBeUndefined()
    expect(owed(quarter, iso(2026, 12, 7, 8, 0), at(2026, 12, 7, 16, 0))).toEqual({ due: at(2026, 12, 7, 16, 0), missed: [] })
    expect(owed(quarter, iso(2026, 12, 7, 16, 0), at(2026, 12, 7, 16, 10))).toBeUndefined()
    expect(owed(quarter, iso(2026, 12, 7, 16, 0), new Date(at(2026, 12, 7, 16, 15).getTime() - 5_000))).toBeUndefined()
    expect(owed(quarter, new Date(at(2026, 12, 7, 16, 0).getTime() + 7_000).toISOString(), at(2026, 12, 7, 16, 15))).toEqual({ due: at(2026, 12, 7, 16, 15), missed: [] })
    expect(owed(quarter, iso(2026, 12, 7, 23, 50), at(2026, 12, 8, 0, 10))).toBeUndefined()
    expect(owed(quarter, iso(2026, 12, 7, 23, 50), at(2026, 12, 8, 9, 0))).toBeDefined()
    expect(owed(quarter, iso(2026, 12, 8, 10, 0), at(2026, 12, 8, 13, 0))?.missed).toEqual([])
    expect(owed(quarter, iso(2026, 12, 11, 16, 0), at(2026, 12, 12, 10, 0))?.due).toEqual(at(2026, 12, 11, 23, 45))
    expect(owed(quarter, iso(2026, 12, 11, 23, 45), at(2026, 12, 13, 10, 0))).toBeUndefined()
  })
})

describe('every kind owes the latest due time after its baseline', () => {
  it('a repeat left behind on its own day is caught up on a day it does not run, with the latest slot as due', () => {
    const greenhouse = { days: [3], hour: 6, minute: 0, every: 30 }
    const found = owed(greenhouse, iso(2026, 12, 9, 14, 0), at(2026, 12, 10, 7, 0))
    expect(found).toEqual({ due: at(2026, 12, 9, 23, 30), missed: [] })
    expect(owed(greenhouse, iso(2026, 12, 10, 7, 0), at(2026, 12, 10, 18, 0))).toBeUndefined()
    expect(owed(greenhouse, iso(2026, 12, 9, 14, 0), at(2026, 12, 17, 5, 0))?.due).toEqual(at(2026, 12, 16, 23, 30))
    expect(lateLine(found!, at(2026, 12, 10, 7, 0))).toContain('due 2026-12-09 23:30 and starts 7 h 30 min late.')
    const daily = { days: [0, 1, 2, 3, 4, 5, 6], hour: 20, minute: 15 }
    expect(owed(daily, iso(2026, 12, 9, 20, 16), at(2026, 12, 11, 1, 0))?.due).toEqual(at(2026, 12, 10, 20, 15))
  })

  it('work kept during its own due minute is owed in that minute, for a one-time, a weekly and a repeating task, and a run started in that minute is not owed again', () => {
    const saved = new Date(2026, 11, 14, 15, 20, 40)
    const now = new Date(2026, 11, 14, 15, 20, 55)
    const once = scheduleFrom({ time: '15:20', date: '2026-12-14' }, saved)
    for (const schedule of [once, { days: [1], hour: 15, minute: 20 }, { days: [1], hour: 15, minute: 20, every: 45 }]) {
      expect(owed(schedule, keptAt(saved), now)?.due).toEqual(at(2026, 12, 14, 15, 20))
      expect(owed(schedule, new Date(2026, 11, 14, 15, 20, 50).toISOString(), now)).toBeUndefined()
    }
    expect(owed(once, keptAt(new Date(2026, 11, 14, 15, 21, 0)), new Date(2026, 11, 14, 15, 21, 30))).toBeUndefined()
  })
})

describe('clock change days', () => {
  const zone = process.env['TZ']
  afterEach(() => { if (zone === undefined) delete process.env['TZ']; else process.env['TZ'] = zone })
  it('a 02:30 task is owed once on a day with no 02:30 and once on a day with two', () => {
    process.env['TZ'] = 'America/New_York'
    const night = { days: [0], hour: 2, minute: 30 }
    const spring = owed(night, iso(2027, 3, 13, 12), at(2027, 3, 14, 12))
    expect(spring?.missed).toEqual([])
    expect(owed(night, spring!.due.toISOString(), at(2027, 3, 14, 23))).toBeUndefined()
    const autumn = owed(night, iso(2027, 11, 6, 12), at(2027, 11, 7, 12))
    expect(autumn?.missed).toEqual([])
    expect(owed(night, new Date(autumn!.due.getTime() + 60_000).toISOString(), at(2027, 11, 7, 23))).toBeUndefined()
  })
})

describe('nextDue and the late line', () => {
  it('names the coming due time, also for a repeat by minutes', () => {
    expect(nextDue({ days: [1, 2, 3, 4, 5], hour: 7, minute: 40 }, at(2026, 12, 11, 8))).toEqual(at(2026, 12, 14, 7, 40))
    expect(nextDue({ days: [1], hour: 9, minute: 0, every: 30 }, at(2026, 12, 7, 9, 10))).toEqual(at(2026, 12, 7, 9, 30))
    expect(nextDue({ days: [], hour: 9, minute: 0, on: '2026-12-01' }, at(2026, 12, 7, 9, 10))).toBeUndefined()
  })

  it('a run on time has today\'s turn bytes; a late one gets one line with the due time, how late, and the passed-over dates', () => {
    const flour = { days: [1, 2, 3, 4, 5], hour: 7, minute: 40 }
    const onTime = owed(flour, iso(2026, 12, 9, 7, 41), at(2026, 12, 10, 7, 42))!
    expect(lateLine(onTime, at(2026, 12, 10, 7, 42))).toBeUndefined()
    expect(scheduledTurn(undefined)).toBe('This runs a task the person already set up; never offer to set it up. Report only what is new since its last run; if nothing is, write nothing, not even a first line. Start from its saved procedure or the page already open here; when the sign-in has expired, ask the person and stop.')
    const late = lateLine(owed(flour, iso(2026, 12, 7, 7, 41), at(2026, 12, 10, 13, 5))!, at(2026, 12, 10, 13, 5))!
    expect(late).toBe('This run was due 2026-12-10 07:40 and starts 5 h 25 min late. 2 earlier runs were passed over: 2026-12-08, 2026-12-09. Say in a few words that it is late; if the lateness makes the work pointless, say so in one line instead of doing it.')
    expect(scheduledTurn(late)).toBe(`${scheduledTurn()}\n${late}`)
  })
})
