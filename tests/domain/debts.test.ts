import { describe, expect, it } from 'vitest';
import { backfillPayments, debtProgress, scheduleDates, unpaidSchedule } from '../../src/domain/debts';
import type { Debt, SpaceState, Tx } from '../../src/domain/types';

const debt: Debt = { id: 'd1', name: 'Loan', currency: 'EUR', total: 1200, installment: 100, count: 12, firstDue: '2026-01-05', dueDay: 5 };
const empty = (): SpaceState => ({ category: {}, tx: {}, transfer: {}, exchange: {}, debt: { d1: debt }, recurring: {}, user: {}, invite: {} });
const pay = (id: string, date: string, amount = 100, extra: Partial<Tx> = {}): Tx =>
  ({ id, kind: 'expense', date, amount, currency: 'EUR', enteredBy: 'u', debtId: 'd1', ...extra });

describe('debts', () => {
  it('schedule clamps day and crosses years', () => {
    const d = { ...debt, firstDue: '2026-11-30', dueDay: 31, count: 5 };
    expect(scheduleDates(d)).toEqual(['2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
  });
  it('progress with 3 payments', () => {
    const s = empty();
    for (const [i, d] of ['2026-01-05', '2026-02-05', '2026-03-05'].entries()) s.tx['p' + i] = pay('p' + i, d);
    const p = debtProgress(s, 'd1', '2026-03-10');
    expect(p).toMatchObject({ paidCount: 3, paidAmount: 300, remainingAmount: 900, remainingCount: 9, nextDue: '2026-04-05', overdueCount: 0, estimatedEnd: '2026-12-05' });
  });
  it('overdue shifts estimated end across year boundary', () => {
    const s = empty();
    s.tx.p0 = pay('p0', '2026-01-05');
    const p = debtProgress(s, 'd1', '2026-04-10'); // 4 dates passed, 1 paid
    expect(p.overdueCount).toBe(3);
    expect(p.estimatedEnd).toBe('2027-03-05');
  });
  it('backfill then progress', () => {
    const s = empty();
    const txs = backfillPayments(debt, 4, 'u', 'backfill');
    expect(txs).toHaveLength(4);
    expect(txs[3]).toMatchObject({ date: '2026-04-05', amount: 100, kind: 'expense', debtId: 'd1', note: 'backfill' });
    txs.forEach((t, i) => (s.tx['b' + i] = { ...t, id: 'b' + i }));
    expect(debtProgress(s, 'd1', '2026-04-06').paidCount).toBe(4);
    expect(backfillPayments(debt, 99, 'u', 'backfill')).toHaveLength(12);
  });
  it('remaining floors at 0', () => {
    const s = empty();
    s.debt.d1 = { ...debt, total: 1150 };
    for (let i = 0; i < 12; i++) s.tx['p' + i] = pay('p' + i, scheduleDates(debt)[i]);
    const p = debtProgress(s, 'd1', '2028-01-01');
    expect(p).toMatchObject({ remainingAmount: 0, remainingCount: 0, nextDue: undefined, estimatedEnd: undefined, overdueCount: 0 });
  });
  it('ignores other-currency payments and throws on unknown', () => {
    const s = empty();
    s.tx.x = pay('x', '2026-01-05', 100, { currency: 'TRY' });
    expect(debtProgress(s, 'd1', '2026-01-06').paidAmount).toBe(0);
    expect(() => debtProgress(s, 'nope', '2026-01-06')).toThrow('unknown debt');
  });
  describe('unpaidSchedule', () => {
    it('caps last entry when total < count x installment', () => {
      const s = empty();
      s.debt.d1 = { ...debt, total: 1150 };
      const u = unpaidSchedule(s, 'd1', '2026-01-01');
      expect(u).toHaveLength(12);
      expect(u[11].amount).toBe(50);
      expect(u.reduce((a, x) => a + x.amount, 0)).toBe(1150);
    });
    it('last entry absorbs extra when total > count x installment', () => {
      const s = empty();
      s.debt.d1 = { ...debt, total: 1250 };
      const u = unpaidSchedule(s, 'd1', '2026-01-01');
      expect(u[11].amount).toBe(150);
      expect(u.reduce((a, x) => a + x.amount, 0)).toBe(1250);
    });
    it('with 3 paid: 9 entries summing to remaining', () => {
      const s = empty();
      s.debt.d1 = { ...debt, total: 1150 };
      for (let i = 0; i < 3; i++) s.tx['p' + i] = pay('p' + i, scheduleDates(debt)[i]);
      const u = unpaidSchedule(s, 'd1', '2026-04-01');
      expect(u).toHaveLength(9);
      expect(u[0].date).toBe('2026-04-05');
      expect(u.reduce((a, x) => a + x.amount, 0)).toBe(debtProgress(s, 'd1', '2026-04-01').remainingAmount);
    });
  });
});
