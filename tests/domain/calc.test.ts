import { describe, it, expect } from 'vitest';
import { emptyState } from '../../src/domain/events';
import type { SpaceState, Tx, Recurring } from '../../src/domain/types';
import { periodOf } from '../../src/core/period';
import { balances, periodTotals } from '../../src/domain/balances';
import { categoryHistory } from '../../src/domain/categories';
import { pendingRecurring } from '../../src/domain/recurring';
import { forecastEnd } from '../../src/domain/forecast';

let n = 0;
const tx = (s: SpaceState, o: Partial<Tx> & Pick<Tx, 'kind' | 'date' | 'amount'>) => {
  const id = `t${n++}`;
  s.tx[id] = { id, currency: 'EUR', enteredBy: 'u1', ...o };
};
const rec = (s: SpaceState, o: Partial<Recurring> & Pick<Recurring, 'id'>) => {
  s.recurring[o.id] = { name: o.id, kind: 'expense', amount: 1000, currency: 'EUR', dayOfMonth: 1, fromPeriod: '2026-01', ...o };
};

describe('balances', () => {
  it('handles expense, income, transfer, exchange and upTo', () => {
    const s = emptyState();
    tx(s, { kind: 'income', date: '2026-11-01', amount: 100000 });
    tx(s, { kind: 'expense', date: '2026-11-02', amount: 2500 });
    s.transfer.a = { id: 'a', transferId: 'x', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-03', amount: 5000, currency: 'EUR', enteredBy: 'u1' };
    s.transfer.b = { id: 'b', transferId: 'y', direction: 'in', counterpartSpaceId: 's2', date: '2026-11-04', amount: 700, currency: 'EUR', enteredBy: 'u1' };
    s.exchange.e = { id: 'e', date: '2026-11-05', fromAmount: 10000, fromCurrency: 'EUR', toAmount: 350000, toCurrency: 'TRY', enteredBy: 'u1' };
    expect(balances(s)).toEqual({ EUR: 100000 - 2500 - 5000 + 700 - 10000, TRY: 350000 });
    expect(balances(s, '2026-11-02')).toEqual({ EUR: 97500 });
  });
});

describe('periodTotals', () => {
  it('buckets by day, category, member and uncategorized; period boundaries', () => {
    const s = emptyState();
    tx(s, { kind: 'expense', date: '2026-11-25', amount: 300, categoryId: 'c1' });
    tx(s, { kind: 'expense', date: '2026-11-26', amount: 400 });
    tx(s, { kind: 'expense', date: '2026-11-26', amount: 100, categoryId: 'c1', enteredBy: 'u2' });
    tx(s, { kind: 'income', date: '2026-11-27', amount: 5000 });
    tx(s, { kind: 'expense', date: '2026-11-27', amount: 9, currency: 'TRY' });
    s.transfer.b = { id: 'b', transferId: 'y', direction: 'in', counterpartSpaceId: 's2', date: '2026-12-01', amount: 700, currency: 'EUR', enteredBy: 'u2' };
    s.transfer.c = { id: 'c', transferId: 'z', direction: 'out', counterpartSpaceId: 's2', date: '2026-12-02', amount: 200, currency: 'EUR', enteredBy: 'u1' };
    expect(periodOf('2026-11-25', 26).key).toBe('2026-11');
    expect(periodOf('2026-11-26', 26).key).toBe('2026-12');
    const t = periodTotals(s, periodOf('2026-11-26', 26), 'EUR');
    expect(t.income).toBe(5000);
    expect(t.expense).toBe(500);
    expect(t.transferIn).toBe(700);
    expect(t.transferOut).toBe(200);
    expect(t.byCategory).toEqual({ uncategorized: 400, c1: 100 });
    expect(t.byDay).toEqual({ '2026-11-26': 500 });
    expect(t.byMember).toEqual({ u1: { in: 5000, spent: 400 }, u2: { in: 700, spent: 100 } });
    const old = periodTotals(s, periodOf('2026-11-25', 26), 'EUR');
    expect(old.expense).toBe(300);
  });
});

describe('categoryHistory', () => {
  it('returns n periods oldest first', () => {
    const s = emptyState();
    tx(s, { kind: 'expense', date: '2026-10-30', amount: 300, categoryId: 'c1' });
    tx(s, { kind: 'expense', date: '2026-11-30', amount: 100 });
    const h = categoryHistory(s, periodOf('2026-11-30', 26), 3, 26, 'EUR');
    expect(h.map((x) => x.periodKey)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(h[1].byCategory).toEqual({ c1: 300 });
    expect(h[2].byCategory).toEqual({ uncategorized: 100 });
    expect(h[0].byCategory).toEqual({});
  });
});

describe('pendingRecurring', () => {
  it('marks paid/unpaid, filters activity and clamps days', () => {
    const s = emptyState();
    const p = periodOf('2027-02-10', 26); // 26 Jan - 25 Feb, key 2027-02
    rec(s, { id: 'r1', dayOfMonth: 31 });
    rec(s, { id: 'r2', dayOfMonth: 5 });
    rec(s, { id: 'r3', fromPeriod: '2027-03' });
    rec(s, { id: 'r4', toPeriod: '2027-01' });
    tx(s, { kind: 'expense', date: '2027-02-06', amount: 1000, recurringId: 'r2', recurringPeriod: '2027-02' });
    const r = pendingRecurring(s, p);
    expect(r.map((x) => x.rec.id).sort()).toEqual(['r1', 'r2']);
    const r1 = r.find((x) => x.rec.id === 'r1')!;
    const r2 = r.find((x) => x.rec.id === 'r2')!;
    expect(r1.dueDate).toBe('2027-01-31');
    expect(r1.paid).toBe(false);
    expect(r2.dueDate).toBe('2027-02-05');
    expect(r2.paid).toBe(true);
    expect(r2.paidTx?.recurringId).toBe('r2');
    // day 31 in period 26 Jan..25 Feb for a Feb-only calendar clamp: period 1 Feb..28 Feb
    const p1 = periodOf('2027-02-10', 1);
    expect(pendingRecurring(s, p1).find((x) => x.rec.id === 'r1')!.dueDate).toBe('2027-02-28');
  });
});

describe('pendingRecurring with linked debts', () => {
  const p = periodOf('2026-11-10', 1);
  const mk = (debt: Record<string, unknown> | null) => {
    const s = emptyState();
    if (debt) s.debt.d1 = { id: 'd1', name: 'D', currency: 'EUR', total: 2000, installment: 1000, count: 2, firstDue: '2026-10-05', dueDay: 5, ...debt } as SpaceState['debt'][string];
    rec(s, { id: 'r1', debtId: 'd1' });
    return s;
  };
  it('open debt stays pending', () => {
    expect(pendingRecurring(mk({}), p).map((x) => x.rec.id)).toEqual(['r1']);
  });
  it('closed debt is skipped', () => {
    expect(pendingRecurring(mk({ closed: true }), p)).toEqual([]);
  });
  it('fully paid debt is skipped', () => {
    const s = mk({});
    tx(s, { kind: 'expense', date: '2026-10-05', amount: 1000, debtId: 'd1' });
    tx(s, { kind: 'expense', date: '2026-11-05', amount: 1000, debtId: 'd1' });
    expect(pendingRecurring(s, p)).toEqual([]);
    expect(forecastEnd(s, p, '2026-11-10', 'EUR', 1).projected).toBe(-2000);
  });
});

describe('forecastEnd', () => {
  const p = periodOf('2026-11-30', 26); // 26 Nov - 25 Dec, 30 days
  it('no history', () => {
    const s = emptyState();
    tx(s, { kind: 'income', date: '2026-11-26', amount: 100000 });
    tx(s, { kind: 'expense', date: '2026-11-27', amount: 3000 });
    tx(s, { kind: 'expense', date: '2026-11-27', amount: 500, debtId: 'd' });
    rec(s, { id: 'r1', amount: 2000, dayOfMonth: 1 });
    rec(s, { id: 'r2', kind: 'income', amount: 500, dayOfMonth: 1 });
    const f = forecastEnd(s, p, '2026-11-30', 'EUR', 26); // elapsed 5, left 26
    expect(f.now).toBe(100000 - 3500);
    expect(f.pendingFixed).toBe(1500);
    expect(f.dailyRate).toBe(600);
    expect(f.projected).toBe(96500 - 1500 - 600 * 25);
  });
  it('with 3-period history', () => {
    const s = emptyState();
    tx(s, { kind: 'expense', date: '2026-11-01', amount: 3000 }); // 26 Oct-25 Nov: 31 days
    tx(s, { kind: 'expense', date: '2026-10-01', amount: 3000 }); // 26 Sep-25 Oct: 30 days
    tx(s, { kind: 'expense', date: '2026-09-01', amount: 3000, recurringId: 'x' }); // 26 Aug-25 Sep: 31 days, fixed only
    tx(s, { kind: 'expense', date: '2026-11-26', amount: 1000 });
    const f = forecastEnd(s, p, '2026-11-26', 'EUR', 26);
    const hist = 6000 / (31 + 30 + 31);
    expect(f.dailyRate).toBe(Math.round(0.5 * 1000 + 0.5 * hist));
  });
  it('day 1 with no spend uses history only', () => {
    const s = emptyState();
    tx(s, { kind: 'expense', date: '2026-11-01', amount: 3100 });
    const f = forecastEnd(s, p, '2026-11-26', 'EUR', 26);
    expect(f.dailyRate).toBe(100);
  });
  it('last day has no variable projection', () => {
    const s = emptyState();
    tx(s, { kind: 'expense', date: '2026-12-20', amount: 9000 });
    const f = forecastEnd(s, p, '2026-12-25', 'EUR', 26);
    expect(f.projected).toBe(f.now - f.pendingFixed);
  });
});
