import { describe, it, expect } from 'vitest'
import { ymd, parseYmd, isDay, addDays, dayName, dayInSentence, shortDate, lastPlannable } from './days'

describe('calendar days', () => {
  it('is the local day, not the UTC one', () => {
    // 01:00 local on the 21st is still the 20th in UTC for anyone east of it.
    expect(ymd(new Date(2026, 10, 21, 1, 0))).toBe('2026-11-21')
    expect(ymd(new Date(2026, 10, 21, 23, 59))).toBe('2026-11-21')
  })

  it('round-trips', () => {
    expect(ymd(parseYmd('2026-01-05'))).toBe('2026-01-05')
  })

  it('crosses month ends, year ends and leap days', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-11-20', -7)).toBe('2026-11-13')
    expect(lastPlannable('2026-11-20')).toBe('2027-11-20')
  })

  it('rejects what a half-typed date box hands over', () => {
    expect(isDay('2026-11-20')).toBe(true)
    for (const bad of ['', null, undefined, '2026-02-31', '2026-13-01', '0002-11-20', '20-11-2026', '2026-11-2', 20261120]) {
      expect(isDay(bad)).toBe(false)
    }
  })

  it('names the days around today', () => {
    expect(dayName('2026-11-20', '2026-11-20')).toBe('Today')
    expect(dayName('2026-11-21', '2026-11-20')).toBe('Tomorrow')
    expect(dayName('2026-11-19', '2026-11-20')).toBe('Yesterday')
    expect(dayName('2026-11-25', '2026-11-20')).toMatch(/25/)
    // Across a month end, so "tomorrow" isn't just "day + 1".
    expect(dayName('2026-12-01', '2026-11-30')).toBe('Tomorrow')
  })

  it('lowercases only the relative words mid-sentence', () => {
    expect(dayInSentence('2026-11-21', '2026-11-20')).toBe('tomorrow')
    expect(dayInSentence('2026-11-25', '2026-11-20')).toBe(shortDate('2026-11-25'))
  })
})
