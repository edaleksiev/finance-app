import { describe, expect, it } from 'vitest';
import { emptyState } from '../../src/domain/events';
import { upcoming, type Spaces } from '../../src/domain/aggregate';
import { OVERDUE_DAYS, dueList, primaryCurrency } from '../../src/domain/due';
import type { SpaceState } from '../../src/domain/types';

const mk = (id: string, startDay: number): SpaceState => {
  const s = emptyState();
  s.meta = { id, name: id, kind: 'personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: startDay, members: [] };
  return s;
};

function fixture(): Spaces {
  const a = mk('a', 26);
  a.recurring.r1 = { id: 'r1', name: 'Rent', kind: 'expense', amount: 90000, currency: 'EUR', categoryId: 'c1', dayOfMonth: 1, fromPeriod: '2026-11' };
  a.recurring.r2 = { id: 'r2', name: 'Salary', kind: 'income', amount: 300000, currency: 'EUR', dayOfMonth: 26, fromPeriod: '2026-11' };
  a.recurring.r3 = { id: 'r3', name: 'Loan', kind: 'expense', amount: 50000, currency: 'EUR', dayOfMonth: 10, fromPeriod: '2026-11', debtId: 'd1' };
  a.debt.d1 = { id: 'd1', name: 'Car loan', currency: 'EUR', total: 600000, installment: 50000, count: 12, firstDue: '2026-11-10', dueDay: 10 };
  // salary of the period ending in December is paid
  a.tx.p1 = { id: 'p1', kind: 'income', date: '2026-11-26', amount: 300000, currency: 'EUR', enteredBy: 'u', recurringId: 'r2', recurringPeriod: '2026-12' };
  const b = mk('b', 1);
  b.recurring.r9 = { id: 'r9', name: 'Internet', kind: 'expense', amount: 4000, currency: 'EUR', dayOfMonth: 15, fromPeriod: '2026-11' };
  return [{ id: 'a', state: a }, { id: 'b', state: b }];
}

describe('dueList', () => {
  it('lists the same items as upcoming(), with what the Paid action and the loan link need', () => {
    const sp = fixture();
    const list = dueList(sp, '2026-11-27', 30);
    const plain = list.map(({ date, spaceId, kind, name, amount, currency, kindIncome }) => ({ date, spaceId, kind, name, amount, currency, kindIncome }));
    expect(plain).toEqual(upcoming(sp, '2026-11-27', 30));
    const rent = list.filter((i) => i.name === 'Rent');
    expect(rent.map((i) => [i.date, i.periodKey, i.recurring?.id])).toEqual([
      ['2026-11-01', '2026-11', 'r1'],
      ['2026-12-01', '2026-12', 'r1'],
    ]);
    const loan = list.find((i) => i.kind === 'installment')!;
    expect(loan.debtId).toBe('d1');
    expect(loan.recurring).toBeUndefined();
    expect(list.filter((i) => i.name === 'Salary').map((i) => i.periodKey)).toEqual(['2027-01']); // the paid one is gone
    expect(new Set(list.map((i) => i.key)).size).toBe(list.length);
  });

  it('one look-back for overdue items, shared with upcoming(): 30 days', () => {
    expect(OVERDUE_DAYS).toBe(30);
    const sp = fixture();
    const today = '2026-11-27';
    // the oldest listed date is never older than the shared look-back
    for (const i of dueList(sp, today, 0)) expect(i.date >= '2026-10-28').toBe(true);
    expect(upcoming(sp, today, 0).map((i) => i.date)).toEqual(dueList(sp, today, 0).map((i) => i.date));
  });

  it('upcoming() returns plain items (no Paid/loan references)', () => {
    for (const i of upcoming(fixture(), '2026-11-27', 30)) expect(Object.keys(i).sort()).toEqual(['amount', 'currency', 'date', 'kind', 'kindIncome', 'name', 'spaceId']);
  });

  it('empty spaces give an empty list', () => {
    expect(dueList([{ id: 'x', state: mk('x', 1) }], '2026-11-27', 30)).toEqual([]);
  });
});

describe('primaryCurrency', () => {
  it('largest absolute balance; ties go to EUR, then alphabetical', () => {
    expect(primaryCurrency({ EUR: 100, TRY: -500 })).toBe('TRY');
    expect(primaryCurrency({ TRY: 0, USD: 0, EUR: 0 })).toBe('EUR');
    expect(primaryCurrency({ USD: 0, TRY: 0 })).toBe('TRY');
    expect(primaryCurrency({})).toBeUndefined();
  });
});
