import { describe, expect, it } from 'vitest';
import { emptyState } from '../../src/domain/events';
import type { Spaces } from '../../src/domain/aggregate';
import { dueList } from '../../src/domain/due';
import { carryOver, expectedLeft } from '../../src/domain/outlook';
import type { SpaceState } from '../../src/domain/types';

const mk = (id: string, currencies = ['EUR']): SpaceState => {
  const s = emptyState();
  s.meta = { id, name: id, kind: 'personal', currencies, baseCurrency: currencies[0], periodStartDay: 1, members: [] };
  return s;
};
const tx = (s: SpaceState, id: string, kind: 'income' | 'expense', date: string, amount: number, currency = 'EUR', extra: object = {}) => {
  s.tx[id] = { id, kind, date, amount, currency, enteredBy: 'u', ...extra } as never;
};
const period = { start: '2026-11-01', end: '2026-11-30' };
const today = '2026-11-10';

describe('carryOver', () => {
  it('is the balance the day before the range start, negative allowed, per currency', () => {
    const a = mk('a', ['EUR', 'TRY']);
    tx(a, 't1', 'income', '2026-09-01', 100000);
    tx(a, 't2', 'expense', '2026-10-31', 130000);
    tx(a, 't3', 'expense', '2026-11-01', 5000); // inside the range: not carried
    tx(a, 't4', 'income', '2026-10-15', 7000, 'TRY');
    const sp: Spaces = [{ id: 'a', state: a }];
    expect(carryOver(sp, '2026-11-01')).toEqual({ EUR: -30000, TRY: 7000 });
  });
  it('empty gives zeros', () => {
    expect(carryOver([{ id: 'a', state: mk('a') }], '2026-11-01')).toEqual({ EUR: 0 });
  });
});

describe('expectedLeft', () => {
  const base = () => {
    const a = mk('a', ['EUR', 'TRY']);
    tx(a, 'i0', 'income', '2026-10-30', 200000);
    a.recurring.rent = { id: 'rent', name: 'Rent', kind: 'expense', amount: 90000, currency: 'EUR', dayOfMonth: 15, fromPeriod: '2026-11' };
    a.recurring.sal = { id: 'sal', name: 'Salary', kind: 'income', amount: 300000, currency: 'EUR', dayOfMonth: 25, fromPeriod: '2026-11' };
    a.debt.d1 = { id: 'd1', name: 'Loan', currency: 'EUR', total: 600000, installment: 50000, count: 12, firstDue: '2026-11-20', dueDay: 20 };
    return a;
  };

  it('current - unpaid rent - unpaid installment + unpaid salary', () => {
    const r = expectedLeft([{ id: 'a', state: base() }], period, today, 'EUR');
    expect(r).toEqual({ recordedAtEnd: 200000, unpaidOut: 140000, unpaidIn: 300000, expected: 360000 });
  });

  it('excludes items due after the period end', () => {
    const a = base();
    a.recurring.later = { id: 'later', name: 'Later', kind: 'expense', amount: 1111, currency: 'EUR', dayOfMonth: 1, fromPeriod: '2026-12' };
    expect(expectedLeft([{ id: 'a', state: a }], period, today, 'EUR').unpaidOut).toBe(140000);
  });

  it('excludes paid items', () => {
    const a = base();
    tx(a, 'p', 'expense', '2026-11-05', 90000, 'EUR', { recurringId: 'rent', recurringPeriod: '2026-11' });
    const r = expectedLeft([{ id: 'a', state: a }], period, today, 'EUR');
    expect(r.unpaidOut).toBe(50000);
    expect(r.recordedAtEnd).toBe(110000);
    expect(r.expected).toBe(110000 - 50000 + 300000);
  });

  it('includes overdue items dated inside the period, excludes those before it', () => {
    const a = base();
    a.recurring.early = { id: 'early', name: 'Early', kind: 'expense', amount: 2000, currency: 'EUR', dayOfMonth: 3, fromPeriod: '2026-10' }; // 3 Nov overdue, 3 Oct before
    const r = expectedLeft([{ id: 'a', state: a }], period, today, 'EUR');
    expect(r.unpaidOut).toBe(142000);
  });

  it('ignores other currencies', () => {
    const a = base();
    expect(expectedLeft([{ id: 'a', state: a }], period, today, 'TRY')).toEqual({ recordedAtEnd: 0, unpaidOut: 0, unpaidIn: 0, expected: 0 });
  });

  it('empty is all zeros, unknown currency too, no NaN', () => {
    const z = { recordedAtEnd: 0, unpaidOut: 0, unpaidIn: 0, expected: 0 };
    expect(expectedLeft([], period, today, 'EUR')).toEqual(z);
    expect(expectedLeft([{ id: 'a', state: mk('a') }], period, today, 'USD')).toEqual(z);
  });

  it('paying a fixed item early (recorded at its future due date) leaves expected unchanged', () => {
    const a = mk('a');
    tx(a, 'i0', 'income', '2026-11-01', 200000);
    a.recurring.rent = { id: 'rent', name: 'Rent', kind: 'expense', amount: 90000, currency: 'EUR', dayOfMonth: 15, fromPeriod: '2026-11' };
    const sp: Spaces = [{ id: 'a', state: a }];
    expect(expectedLeft(sp, period, today, 'EUR').expected).toBe(110000);
    tx(a, 'p', 'expense', '2026-11-15', 90000, 'EUR', { recurringId: 'rent', recurringPeriod: '2026-11' });
    expect(expectedLeft(sp, period, today, 'EUR').expected).toBe(110000);
  });

  it('a future-dated expense inside the period reduces expected; one after period.end does not', () => {
    const a = mk('a');
    tx(a, 'i0', 'income', '2026-11-01', 200000);
    const sp: Spaces = [{ id: 'a', state: a }];
    expect(expectedLeft(sp, period, today, 'EUR').expected).toBe(200000);
    tx(a, 'f', 'expense', '2026-11-20', 7000);
    expect(expectedLeft(sp, period, today, 'EUR').expected).toBe(193000);
    tx(a, 'g', 'expense', '2026-12-05', 5000);
    expect(expectedLeft(sp, period, today, 'EUR').expected).toBe(193000);
  });

  it('a large one-off expense early in the period only lowers expected by its own amount', () => {
    const a = base();
    const before = expectedLeft([{ id: 'a', state: a }], period, today, 'EUR');
    tx(a, 'big', 'expense', '2026-11-02', 50298);
    const after = expectedLeft([{ id: 'a', state: a }], period, today, 'EUR');
    expect(before.expected - after.expected).toBe(50298);
    expect(after.unpaidOut).toBe(before.unpaidOut);
  });

  it('an unpaid item inside the 30-day lookback but before period.start is excluded by the period filter', () => {
    const a = mk('a');
    tx(a, 'i0', 'income', '2026-10-01', 100000);
    a.recurring.pre = { id: 'pre', name: 'Pre', kind: 'expense', amount: 7000, currency: 'EUR', dayOfMonth: 25, fromPeriod: '2026-10' }; // 25 Oct: listed by dueList, before start
    a.recurring.in = { id: 'in', name: 'In', kind: 'expense', amount: 3000, currency: 'EUR', dayOfMonth: 28, fromPeriod: '2026-10' };
    const sp: Spaces = [{ id: 'a', state: a }];
    const per = { start: '2026-10-26', end: '2026-11-24' };
    expect(dueList(sp, '2026-11-05', 30).some((i) => i.date === '2026-10-25')).toBe(true);
    expect(expectedLeft(sp, per, '2026-11-05', 'EUR')).toEqual({ recordedAtEnd: 100000, unpaidOut: 3000, unpaidIn: 0, expected: 97000 });
  });

  it('a past period (today after period.end) and today === period.end do not crash and ignore items after the end', () => {
    const a = mk('a');
    tx(a, 'i0', 'income', '2026-09-30', 100000);
    a.recurring.oct = { id: 'oct', name: 'Oct', kind: 'expense', amount: 4000, currency: 'EUR', dayOfMonth: 20, fromPeriod: '2026-10' };
    a.recurring.nov = { id: 'nov', name: 'Nov', kind: 'expense', amount: 9000, currency: 'EUR', dayOfMonth: 30, fromPeriod: '2026-11' };
    const sp: Spaces = [{ id: 'a', state: a }];
    const oct = { start: '2026-10-01', end: '2026-10-31' };
    expect(expectedLeft(sp, oct, '2026-11-10', 'EUR')).toEqual({ recordedAtEnd: 100000, unpaidOut: 4000, unpaidIn: 0, expected: 96000 });
    expect(expectedLeft(sp, oct, '2026-10-31', 'EUR')).toEqual({ recordedAtEnd: 100000, unpaidOut: 4000, unpaidIn: 0, expected: 96000 });
  });
});
