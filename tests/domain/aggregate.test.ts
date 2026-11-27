import { describe, it, expect } from 'vitest';
import { emptyState } from '../../src/domain/events';
import type { SpaceState, Tx } from '../../src/domain/types';
import { scopeBalances, scopeTotals, series, upcoming, recent, dayEntries, remainingDebt, type Spaces } from '../../src/domain/aggregate';

let n = 0;
const mk = (id: string, cur: string, startDay: number): SpaceState => {
  const s = emptyState();
  s.meta = { id, name: id, kind: 'shared', currencies: [cur], baseCurrency: cur, periodStartDay: startDay, members: [] };
  return s;
};
const tx = (s: SpaceState, o: Partial<Tx> & Pick<Tx, 'kind' | 'date' | 'amount'>) => {
  const id = `t${String(n++).padStart(3, '0')}`;
  s.tx[id] = { id, currency: s.meta!.baseCurrency, enteredBy: 'a', ...o };
};
const leg = (s: SpaceState, id: string, direction: 'in' | 'out', cp: string, amount: number, date = '2026-11-10') => {
  s.transfer[id] = { id, transferId: id, direction, counterpartSpaceId: cp, date, amount, currency: s.meta!.baseCurrency, enteredBy: 'a' };
};

function fixture() {
  const e1 = mk('e1', 'EUR', 26), e2 = mk('e2', 'EUR', 1), t1 = mk('t1', 'TRY', 1);
  e1.category.c1 = { id: 'c1', name: 'Food', icon: '', color: '' };
  e2.category.c9 = { id: 'c9', name: 'Food', icon: '', color: '', archived: true };
  tx(e1, { kind: 'income', date: '2026-11-05', amount: 100000 });
  tx(e1, { kind: 'expense', date: '2026-11-06', amount: 2000, categoryId: 'c1' });
  tx(e2, { kind: 'expense', date: '2026-11-07', amount: 3000, categoryId: 'c9', enteredBy: 'b' });
  tx(e2, { kind: 'expense', date: '2026-11-08', amount: 500, categoryId: 'gone' });
  tx(e2, { kind: 'expense', date: '2026-11-08', amount: 700 });
  tx(t1, { kind: 'expense', date: '2026-11-09', amount: 9000 });
  leg(e1, 'x1', 'out', 'e2', 4000); leg(e2, 'x2', 'in', 'e1', 4000);
  const sp: Spaces = [{ id: 'e1', state: e1 }, { id: 'e2', state: e2 }, { id: 't1', state: t1 }];
  return { e1, e2, t1, sp };
}

describe('scope totals/balances', () => {
  it('never sums currencies; internal transfers excluded from totals, kept in balances', () => {
    const { sp } = fixture();
    const t = scopeTotals(sp, '2026-11-01', '2026-11-30');
    expect(t.EUR.income).toBe(100000);
    expect(t.EUR.expense).toBe(2000 + 3000 + 500 + 700);
    expect(t.EUR.savings).toBe(100000 - 6200);
    expect(t.EUR.transferIn).toBe(0);
    expect(t.EUR.transferOut).toBe(0);
    expect(t.TRY.expense).toBe(9000);
    expect(t.TRY.income).toBe(0);
    expect(t.EUR.byCategoryName).toEqual({ Food: 5000, uncategorized: 1200 });
    expect(t.EUR.byMember.b).toEqual({ in: 0, spent: 3000 });
    expect(t.EUR.byMember.a).toEqual({ in: 100000, spent: 2000 + 500 + 700 });
    const b = scopeBalances(sp, '2026-11-30');
    expect(b.EUR).toBe(100000 - 6200);
    expect(b.TRY).toBe(-9000);
  });
  it('transfer to out-of-scope space reduces balance and is reported as transferOut, not expense or savings', () => {
    const { sp, e1 } = fixture();
    const only = [sp[0]];
    const t = scopeTotals(only, '2026-11-01', '2026-11-30');
    expect(t.EUR.expense).toBe(2000);
    expect(t.EUR.savings).toBe(98000);
    expect(t.EUR.transferOut).toBe(4000);
    expect(t.EUR.transferIn).toBe(0);
    expect(scopeBalances(only, '2026-11-30').EUR).toBe(100000 - 2000 - 4000);
    expect(Object.keys(e1.transfer)).toHaveLength(1);
  });
  it('empty spaces give zeros and no NaN', () => {
    const sp: Spaces = [{ id: 'e1', state: mk('e1', 'EUR', 1) }];
    expect(scopeTotals(sp, '2026-11-01', '2026-11-30').EUR).toEqual({ income: 0, expense: 0, savings: 0, transferIn: 0, transferOut: 0, byCategoryName: {}, byMember: {} });
    expect(scopeBalances(sp, '2026-11-30')).toEqual({ EUR: 0 });
    expect(scopeTotals([], 'a', 'b')).toEqual({});
    expect(series([], '2026-11-01', '2026-11-03', 'day', 'EUR').every((r) => r.income === 0 && r.expense === 0)).toBe(true);
    expect(remainingDebt(sp, '2026-11-27')).toEqual({});
    expect(recent(sp, 5)).toEqual([]);
    expect(upcoming(sp, '2026-11-27', 30)).toEqual([]);
  });
});

describe('series', () => {
  it('uses calendar months; 25th and 26th share a month bucket but not day buckets', () => {
    const s = mk('e1', 'EUR', 26);
    tx(s, { kind: 'expense', date: '2026-11-25', amount: 100 });
    tx(s, { kind: 'expense', date: '2026-11-26', amount: 200 });
    tx(s, { kind: 'income', date: '2026-12-02', amount: 50 });
    tx(s, { kind: 'expense', date: '2026-11-26', amount: 7, currency: 'TRY' });
    const sp: Spaces = [{ id: 'e1', state: s }];
    const m = series(sp, '2026-11-01', '2026-12-31', 'month', 'EUR');
    expect(m).toEqual([
      { key: '2026-11', label: '11', income: 0, expense: 300 },
      { key: '2026-12', label: '12', income: 50, expense: 0 },
    ]);
    const d = series(sp, '2026-11-24', '2026-11-27', 'day', 'EUR');
    expect(d.map((r) => [r.key, r.label, r.expense])).toEqual([
      ['2026-11-24', '24', 0], ['2026-11-25', '25', 100], ['2026-11-26', '26', 200], ['2026-11-27', '27', 0],
    ]);
  });
  it('weeks start Monday with ISO keys and include empty buckets', () => {
    const s = mk('e1', 'EUR', 1);
    tx(s, { kind: 'expense', date: '2026-11-29', amount: 100 }); // Sunday
    tx(s, { kind: 'expense', date: '2026-11-30', amount: 200 }); // Monday
    const w = series([{ id: 'e1', state: s }], '2026-11-23', '2026-12-13', 'week', 'EUR');
    expect(w.map((r) => [r.key, r.label, r.expense])).toEqual([
      ['2026-W48', '23.11', 100], ['2026-W49', '30.11', 200], ['2026-W50', '07.12', 0],
    ]);
    const sp = [{ id: 'e1', state: s }];
    const k = (a: string) => series(sp, a, a, 'week', 'EUR')[0].key;
    expect(k('2026-12-31')).toBe('2026-W53');
    expect(k('2027-01-04')).toBe('2027-W01');
    expect(series(sp, '2026-12-28', '2027-01-11', 'week', 'EUR').map((r) => [r.key, r.label])).toEqual([
      ['2026-W53', '28.12'], ['2027-W01', '04.01'], ['2027-W02', '11.01'],
    ]);
    expect(series([{ id: 'e1', state: s }], '2027-01-01', '2027-01-01', 'week', 'EUR')[0].key).toBe('2026-W53');
  });
});

describe('upcoming / dayEntries / remainingDebt / recent', () => {
  function f() {
    const a = mk('e1', 'EUR', 26), b = mk('t1', 'TRY', 1);
    a.recurring.r1 = { id: 'r1', name: 'Rent', kind: 'expense', amount: 50000, currency: 'EUR', dayOfMonth: 28, fromPeriod: '2026-01' };
    a.recurring.r2 = { id: 'r2', name: 'Pay', kind: 'income', amount: 90000, currency: 'EUR', dayOfMonth: 1, fromPeriod: '2026-01' };
    a.recurring.r3 = { id: 'r3', name: 'Overdue', kind: 'expense', amount: 100, currency: 'EUR', dayOfMonth: 20, fromPeriod: '2026-01' };
    // paid in the period containing 2026-11-20 (key 2026-11)
    tx(a, { kind: 'expense', date: '2026-11-20', amount: 100, recurringId: 'r3', recurringPeriod: '2026-11' });
    a.recurring.r4 = { id: 'r4', name: 'Late', kind: 'expense', amount: 100, currency: 'EUR', dayOfMonth: 15, fromPeriod: '2026-01' };
    tx(a, { kind: 'expense', date: '2026-11-15', amount: 1, recurringId: 'r4', recurringPeriod: '2026-10' }); // r4 paid for Oct period only
    a.debt.d1 = { id: 'd1', name: 'Loan', currency: 'EUR', total: 30000, installment: 10000, count: 3, firstDue: '2026-11-01', dueDay: 10, closed: false };
    tx(a, { kind: 'expense', date: '2026-11-10', amount: 10000, debtId: 'd1' });
    a.debt.d2 = { id: 'd2', name: 'Closed', currency: 'EUR', total: 5000, installment: 5000, count: 1, firstDue: '2026-12-01', dueDay: 5, closed: true };
    a.debt.d3 = { id: 'd3', name: 'Done', currency: 'EUR', total: 5000, installment: 5000, count: 1, firstDue: '2026-12-01', dueDay: 6 };
    tx(a, { kind: 'expense', date: '2026-12-06', amount: 5000, debtId: 'd3' });
    b.debt.d4 = { id: 'd4', name: 'Try loan', currency: 'TRY', total: 2000, installment: 1000, count: 2, firstDue: '2026-12-01', dueDay: 12 };
    return [{ id: 'e1', state: a }, { id: 't1', state: b }] as Spaces;
  }
  it('merges recurring and installments, skips paid/closed/done, includes overdue, spans two periods', () => {
    const sp = f();
    const u = upcoming(sp, '2026-11-27', 30);
    const names = u.map((x) => `${x.date} ${x.name}`);
    expect(names).toEqual([
      '2026-10-28 Rent', // overdue (unpaid, within 30 days back)
      '2026-11-01 Pay',
      '2026-11-15 Late',
      '2026-11-28 Rent',
      '2026-12-01 Pay',
      '2026-12-10 Loan',
      '2026-12-12 Try loan',
      '2026-12-15 Late',
      '2026-12-20 Overdue',
    ]);
    expect(names).toContain('2026-11-28 Rent');
    expect(names).toContain('2026-12-10 Loan');
    expect(names).not.toContain('2026-12-05 Closed');
    expect(names).not.toContain('2026-12-06 Done');
    expect(names).not.toContain('2026-11-20 Overdue'); // paid for its period
    const rent = u.find((x) => x.name === 'Rent')!;
    expect(rent).toMatchObject({ kind: 'recurring', kindIncome: false, amount: 50000, spaceId: 'e1' });
    expect(u.find((x) => x.name === 'Pay')!.kindIncome).toBe(true);
    const loan = u.find((x) => x.name === 'Loan')!;
    expect(loan).toMatchObject({ kind: 'installment', amount: 10000, currency: 'EUR' });
    expect(u.find((x) => x.name === 'Try loan')!.currency).toBe('TRY');
    expect(u.map((x) => x.date)).toEqual([...u.map((x) => x.date)].sort());
    expect(u.find((x) => x.date < '2026-11-27')).toBeTruthy();
    expect(u.every((x) => x.date >= '2026-10-28' && x.date <= '2026-12-27')).toBe(true);
  });
  it('start-day-1 space: window crossing a month boundary lists both months', () => {
    const a = mk('e1', 'EUR', 1);
    a.recurring.r = { id: 'r', name: 'Sub', kind: 'expense', amount: 500, currency: 'EUR', dayOfMonth: 3, fromPeriod: '2026-01' };
    const u = upcoming([{ id: 'e1', state: a }], '2026-11-27', 10);
    expect(u.filter((x) => x.date >= '2026-11-27').map((x) => x.date)).toEqual(['2026-12-03']);
    expect(u.map((x) => x.date)).toEqual(['2026-11-03', '2026-12-03']);
  });
  it('dayEntries groups transactions per day (due items come from dueList)', () => {
    const sp = f();
    const d = dayEntries(sp, '2026-11-26', '2026-12-02');
    expect(Object.keys(d)).toHaveLength(7);
    expect(d['2026-11-27'].txs).toEqual([]);
    expect(Object.keys(d['2026-11-28'])).toEqual(['txs']);
    const w = dayEntries(sp, '2026-12-01', '2026-12-07');
    expect(w['2026-12-06'].txs.map((x) => [x.spaceId, x.tx.debtId])).toEqual([['e1', 'd3']]);
  });
  it('remainingDebt sums per currency, skipping closed', () => {
    expect(remainingDebt(f(), '2026-11-27')).toEqual({ EUR: 20000, TRY: 2000 });
  });
  it('recent is newest first (date desc, id desc) and does not mutate', () => {
    const { sp } = fixture();
    const before = JSON.stringify(sp);
    const r = recent(sp, 3);
    expect(r.map((x) => x.tx.date)).toEqual(['2026-11-09', '2026-11-08', '2026-11-08']);
    expect(r[1].tx.id > r[2].tx.id).toBe(true);
    expect(JSON.stringify(sp)).toBe(before);
  });
});
