import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { periodOf } from '../../src/core/period';
import { dueList } from '../../src/domain/due';
import { forecastEnd } from '../../src/domain/forecast';
import { pendingRecurring } from '../../src/domain/recurring';
import { deleteDebt, keptRecurringEnd } from '../../src/ui/deleteDebt';
import { fakeEngine, metaEv, put } from './fake';

const SP = 's1';
const setup = () =>
  fakeEngine({
    [SP]: [
      metaEv({ id: SP, name: 'Space 1', currencies: ['USD', 'EUR'], baseCurrency: 'USD', periodStartDay: 1, members: [] }),
      put('debt', 'd1', { name: 'Loan 1', currency: 'USD', total: 40000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20 }),
      put('debt', 'd2', { name: 'Loan 2', currency: 'USD', total: 1000, installment: 100, count: 10, firstDue: '2026-09-20', dueDay: 20 }),
      put('recurring', 'r1', { name: 'Loan 1', kind: 'expense', amount: 10000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2026-12', debtId: 'd1', categoryId: 'c1' }),
      put('recurring', 'r2', { name: 'Loan 2', kind: 'expense', amount: 100, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', debtId: 'd2' }),
      put('tx', 'p1', { kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', enteredBy: 'u1', debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-09', categoryId: 'c1', note: 'First' }),
      put('tx', 'p2', { kind: 'expense', date: '2026-10-20', amount: 10000, currency: 'USD', enteredBy: 'u1', debtId: 'd1' }),
      put('tx', 'p3', { kind: 'expense', date: '2026-11-20', amount: 9000, currency: 'EUR', enteredBy: 'u1', debtId: 'd1' }),
      put('tx', 'o1', { kind: 'expense', date: '2026-11-04', amount: 100, currency: 'USD', enteredBy: 'u1', debtId: 'd2', recurringId: 'r2', recurringPeriod: '2026-11' }),
      put('tx', 'x1', { kind: 'expense', date: '2026-11-05', amount: 700, currency: 'USD', enteredBy: 'u1', note: 'Unrelated' }),
    ],
  });

const untouchedOthers = (st: ReturnType<ReturnType<typeof setup>['engine']['state']>) => {
  expect(st.debt.d2).toBeTruthy();
  expect(st.recurring.r2).toMatchObject({ debtId: 'd2' });
  expect(st.tx.o1).toMatchObject({ debtId: 'd2', recurringId: 'r2', recurringPeriod: '2026-11' });
  expect(st.tx.x1).toMatchObject({ note: 'Unrelated', amount: 700 });
};

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T12:00:00') }));
afterEach(() => vi.useRealTimers());

describe('deleteDebt', () => {
  it('keep: payments stay without debtId (recurring link kept), recurring kept without debtId and ended, loan deleted last', async () => {
    const { engine, calls } = setup();
    const prog: [number, number][] = [];
    const r = await deleteDebt(engine, SP, 'd1', 'keep', (d, t) => prog.push([d, t]));
    expect(r).toEqual({ done: 5, total: 5, failedAt: null });
    expect(prog).toEqual([[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
    expect(calls.map((c) => [c.e.op, c.e.type, c.e.key])).toEqual([
      ['put', 'tx', 'p1'], ['put', 'tx', 'p2'], ['put', 'tx', 'p3'], ['put', 'recurring', 'r1'], ['del', 'debt', 'd1'],
    ]);
    const st = engine.state(SP);
    expect(st.debt.d1).toBeUndefined();
    expect(st.tx.p1).toEqual({
      id: 'p1', kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', enteredBy: 'u1', recurringId: 'r1', recurringPeriod: '2026-09', categoryId: 'c1', note: 'First',
    });
    expect(st.tx.p2).toEqual({ id: 'p2', kind: 'expense', date: '2026-10-20', amount: 10000, currency: 'USD', enteredBy: 'u1' });
    expect(st.tx.p3).toMatchObject({ amount: 9000, currency: 'EUR' });
    expect(st.tx.p3).not.toHaveProperty('debtId');
    // ended at the last period a kept payment settles (2026-09): later installments do not come back as due
    expect(st.recurring.r1).toEqual({ id: 'r1', name: 'Loan 1', kind: 'expense', amount: 10000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2026-09', categoryId: 'c1' });
    untouchedOthers(st);
  });

  it('delete: payments are deleted, recurring kept without debtId', async () => {
    const { engine, calls } = setup();
    const r = await deleteDebt(engine, SP, 'd1', 'delete');
    expect(r).toEqual({ done: 5, total: 5, failedAt: null });
    expect(calls.map((c) => [c.e.op, c.e.type, c.e.key])).toEqual([
      ['del', 'tx', 'p1'], ['del', 'tx', 'p2'], ['del', 'tx', 'p3'], ['put', 'recurring', 'r1'], ['del', 'debt', 'd1'],
    ]);
    const st = engine.state(SP);
    expect(st.tx.p1).toBeUndefined();
    expect(st.tx.p2).toBeUndefined();
    expect(st.tx.p3).toBeUndefined();
    expect(st.debt.d1).toBeUndefined();
    expect(st.recurring.r1).toBeTruthy();
    expect(st.recurring.r1).not.toHaveProperty('debtId');
    // no payment settles any of its periods any more: inert (ends before it starts)
    expect(st.recurring.r1.toPeriod).toBe('2026-08');
    untouchedOthers(st);
  });

  it('keep: the kept recurring item still shows the periods the payments settled as paid', async () => {
    const { engine } = setup();
    const p = periodOf('2026-09-01', 1);
    const before = forecastEnd(engine.state(SP), p, '2026-09-25', 'USD', 1);
    await deleteDebt(engine, SP, 'd1', 'keep');
    const st = engine.state(SP);
    expect(pendingRecurring(st, p).find((r) => r.rec.id === 'r1')).toMatchObject({ paid: true, paidTx: { id: 'p1' } });
    const due = dueList([{ id: SP, state: st }], '2026-10-10', 30);
    expect(due.some((i) => i.key.includes(':r1:2026-09'))).toBe(false);
    expect(forecastEnd(st, p, '2026-09-25', 'USD', 1)).toEqual(before);
    // nothing of the deleted loan comes due in the current period or later
    expect(dueList([{ id: SP, state: st }], '2026-11-10', 60).some((i) => i.key.includes(':r1:') && i.date >= '2026-11-01')).toBe(false);
  });

  it('the end is the earliest of its own end, the period before the current one and the last settled period; never extended', async () => {
    const tx = (id: string, date: string, rec: string, period: string) =>
      put('tx', id, { kind: 'expense', date, amount: 10, currency: 'USD', enteredBy: 'u1', debtId: 'd1', recurringId: rec, recurringPeriod: period });
    const { engine } = fakeEngine({
      [SP]: [
        metaEv({ id: SP, name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 26, members: [] }),
        put('debt', 'd1', { name: 'Loan 1', currency: 'USD', total: 100, installment: 10, count: 10, firstDue: '2026-01-20', dueDay: 20 }),
        // own end first
        put('recurring', 'ra', { name: 'A', kind: 'expense', amount: 10, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-01', toPeriod: '2026-03', debtId: 'd1' }),
        tx('a1', '2026-03-20', 'ra', '2026-03'),
        // the period before the current one (start day 26: 10 Nov is in 2026-11) first, a payment in the current period
        put('recurring', 'rb', { name: 'B', kind: 'expense', amount: 10, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-01', debtId: 'd1' }),
        tx('b1', '2026-11-05', 'rb', '2026-11'),
        // the last settled period first
        put('recurring', 'rc', { name: 'C', kind: 'expense', amount: 10, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-01', debtId: 'd1' }),
        tx('c1', '2026-01-20', 'rc', '2026-01'),
        tx('c2', '2026-05-20', 'rc', '2026-05'),
        // nothing settled: inert, ends in the period before it starts
        put('recurring', 'rd', { name: 'D', kind: 'expense', amount: 10, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-01', debtId: 'd1' }),
      ],
    });
    await deleteDebt(engine, SP, 'd1', 'keep');
    const st = engine.state(SP);
    expect(st.recurring.ra.toPeriod).toBe('2026-03');
    expect(st.recurring.rb.toPeriod).toBe('2026-10');
    expect(st.recurring.rc.toPeriod).toBe('2026-05');
    expect(st.recurring.rd.toPeriod).toBe('2025-12');
    expect(keptRecurringEnd('2026-11-27', 26)).toBe('2026-11'); // 27 Nov is in period 2026-12
    expect(keptRecurringEnd('2026-01-05', 1)).toBe('2025-12');
  });

  it.each(['keep', 'delete'] as const)('%s: stops at the first failure and a retry finishes without repeating work', async (mode) => {
    const { engine, calls, failAttempts } = setup();
    failAttempts(3);
    const prog: number[] = [];
    const r1 = await deleteDebt(engine, SP, 'd1', mode, (d) => prog.push(d));
    expect(r1).toEqual({ done: 2, total: 5, failedAt: 2 });
    expect(prog).toEqual([1, 2]);
    expect(engine.state(SP).debt.d1).toBeTruthy();
    expect(calls.length).toBe(2);

    const r2 = await deleteDebt(engine, SP, 'd1', mode);
    expect(r2).toEqual({ done: 3, total: 3, failedAt: null });
    // each payment is written once over both runs
    const keys = calls.map((c) => c.e.key);
    expect(keys).toEqual(['p1', 'p2', 'p3', 'r1', 'd1']);
    const st = engine.state(SP);
    expect(st.debt.d1).toBeUndefined();
    expect(Object.values(st.tx).filter((x) => x.debtId === 'd1')).toEqual([]);
    expect(Object.values(st.tx).length).toBe(mode === 'keep' ? 5 : 2);
    expect(st.recurring.r1).not.toHaveProperty('debtId');
    untouchedOthers(st);
  });

  // a payment without the recurring link (imported with debtId only, or a second payment in a period) settles nothing:
  // after the delete no period of the kept item may show as unpaid, and neither may a loan with past dates and no payments
  it.each(['keep', 'delete'] as const)('%s: no period of the kept recurring item comes back as due', async (mode) => {
    const { engine } = fakeEngine({
      [SP]: [
        metaEv({ id: SP, name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members: [] }),
        put('debt', 'd1', { name: 'Loan 1', currency: 'USD', total: 40000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20 }),
        put('recurring', 'r1', { name: 'Loan 1', kind: 'expense', amount: 10000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2026-12', debtId: 'd1' }),
        put('tx', 'p1', { kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', enteredBy: 'u1', debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-09' }),
        put('tx', 'p2', { kind: 'expense', date: '2026-10-20', amount: 10000, currency: 'USD', enteredBy: 'u1', debtId: 'd1' }),
      ],
    });
    await deleteDebt(engine, SP, 'd1', mode);
    const st = engine.state(SP);
    expect(st.recurring.r1.toPeriod).toBe(mode === 'keep' ? '2026-09' : '2026-08');
    expect(dueList([{ id: SP, state: st }], '2026-11-10', 60)).toEqual([]);
    if (mode === 'keep') expect(pendingRecurring(st, periodOf('2026-09-01', 1)).find((r) => r.rec.id === 'r1')).toMatchObject({ paid: true });
  });

  it('a test loan with past dates and nothing paid leaves nothing due', async () => {
    const { engine } = fakeEngine({
      [SP]: [
        metaEv({ id: SP, name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members: [] }),
        put('debt', 'd1', { name: 'Test', currency: 'USD', total: 1200, installment: 100, count: 12, firstDue: '2026-06-15', dueDay: 15 }),
        put('recurring', 'r1', { name: 'Test', kind: 'expense', amount: 100, currency: 'USD', dayOfMonth: 15, fromPeriod: '2026-06', toPeriod: '2027-05', debtId: 'd1' }),
      ],
    });
    expect(dueList([{ id: SP, state: engine.state(SP) }], '2026-11-10', 60).length).toBeGreaterThan(0); // before: overdue installments
    await deleteDebt(engine, SP, 'd1', 'keep');
    const st = engine.state(SP);
    expect(st.recurring.r1.toPeriod).toBe('2026-05');
    expect(dueList([{ id: SP, state: st }], '2026-11-10', 60)).toEqual([]);
  });

  it('failure on the loan itself leaves only the loan; a retry deletes it', async () => {
    const { engine, failAttempts } = setup();
    failAttempts(5);
    expect(await deleteDebt(engine, SP, 'd1', 'keep')).toEqual({ done: 4, total: 5, failedAt: 4 });
    expect(engine.state(SP).debt.d1).toBeTruthy();
    expect(await deleteDebt(engine, SP, 'd1', 'keep')).toEqual({ done: 1, total: 1, failedAt: null });
    expect(engine.state(SP).debt.d1).toBeUndefined();
  });

  it('a loan with nothing linked: only the loan is deleted', async () => {
    const { engine, calls } = fakeEngine({
      [SP]: [put('debt', 'd9', { name: 'Solo', currency: 'USD', total: 100, installment: 10, count: 10, firstDue: '2026-09-20', dueDay: 20 })],
    });
    expect(await deleteDebt(engine, SP, 'd9', 'keep')).toEqual({ done: 1, total: 1, failedAt: null });
    expect(calls.map((c) => [c.e.op, c.e.type, c.e.key])).toEqual([['del', 'debt', 'd9']]);
  });
});
