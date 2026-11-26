import { describe, expect, it } from 'vitest';
import { periodOf, shiftPeriod, periodDays, daysLeft, todayISO } from '../../src/core/period';

describe('periodOf', () => {
  it('day before start day', () =>
    expect(periodOf('2026-11-25', 26)).toEqual({ key: '2026-11', start: '2026-10-26', end: '2026-11-25' }));
  it('on start day', () => expect(periodOf('2026-11-26', 26).key).toBe('2026-12'));
  it('year rollover', () => {
    const p = periodOf('2026-12-31', 26);
    expect(p.key).toBe('2027-01');
    expect(p.end).toBe('2027-01-25');
  });
  it('calendar month', () =>
    expect(periodOf('2026-02-15', 1)).toEqual({ key: '2026-02', start: '2026-02-01', end: '2026-02-28' }));
  it('start day clamped in short month', () => {
    const p = periodOf('2027-02-28', 31);
    expect(p.start).toBe('2027-02-28');
    expect(p.key).toBe('2027-03');
    expect(p.end).toBe('2027-03-30');
  });
  it('start day 29-30 in Feb (non-leap and leap)', () => {
    expect(periodOf('2027-02-28', 29).start).toBe('2027-02-28');
    expect(periodOf('2028-02-28', 29)).toEqual({ key: '2028-02', start: '2028-01-29', end: '2028-02-28' });
    expect(periodOf('2028-02-29', 29).key).toBe('2028-03');
  });
  it('periods tile without gaps', () => {
    for (const s of [1, 15, 26, 29, 30, 31]) {
      let p = periodOf('2026-01-01', s);
      for (let i = 0; i < 30; i++) {
        const n = shiftPeriod(p, 1, s);
        expect(periodOf(n.start, s)).toEqual(n);
        expect(periodOf(n.end, s)).toEqual(n);
        expect(periodOf(p.end, s)).toEqual(p);
        expect(shiftPeriod(n, -1, s)).toEqual(p);
        p = n;
      }
    }
  });
});

describe('shiftPeriod', () => {
  it('back across year', () => expect(shiftPeriod(periodOf('2026-01-10', 26), -1, 26).key).toBe('2025-12'));
  it('forward', () => expect(shiftPeriod(periodOf('2026-11-25', 26), 2, 26).key).toBe('2027-01'));
  it('zero', () => expect(shiftPeriod(periodOf('2026-11-25', 26), 0, 26).key).toBe('2026-11'));
});

describe('periodDays / daysLeft', () => {
  const p = periodOf('2026-11-25', 26);
  it('days', () => expect(periodDays(p)).toBe(31));
  it('left incl today', () => {
    expect(daysLeft(p, '2026-11-25')).toBe(1);
    expect(daysLeft(p, '2026-11-20')).toBe(6);
    expect(daysLeft(p, '2026-10-26')).toBe(31);
  });
  it('left clamps', () => {
    expect(daysLeft(p, '2026-12-01')).toBe(0);
    expect(daysLeft(p, '2026-01-01')).toBe(31);
  });
  it('todayISO format', () => expect(todayISO()).toMatch(/^\d{4}-\d{2}-\d{2}$/));
});
