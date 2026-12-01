import { describe, expect, it } from 'vitest';
import { linkableTx, linkFields, unlinkedRecord } from '../../src/domain/debtLink';
import type { Debt, SpaceState, Tx } from '../../src/domain/types';

const debt: Debt = { id: 'd1', name: 'Loan', currency: 'EUR', total: 1200, installment: 100, count: 12, firstDue: '2026-03-05', dueDay: 5 };
const tx = (id: string, date: string, amount: number, extra: Partial<Tx> = {}): Tx => ({ id, kind: 'expense', date, amount, currency: 'EUR', enteredBy: 'u', ...extra });
const state = (txs: Tx[], recurring: SpaceState['recurring'] = {}): SpaceState => ({
  category: {}, tx: Object.fromEntries(txs.map((x) => [x.id, x])), transfer: {}, exchange: {}, debt: { d1: debt }, recurring, user: {}, invite: {},
});

describe('linkableTx', () => {
  it('lists unlinked expenses of the debt currency: installment amount first, then on/after first due, newest first', () => {
    const s = state([
      tx('a', '2026-05-01', 55), // late, other amount
      tx('b', '2026-01-01', 100), // installment amount, before first due
      tx('c', '2026-04-01', 100), // installment amount, after first due
      tx('d', '2026-02-01', 55), // before first due, other amount
      tx('e', '2026-06-01', 100), // installment amount, newest
      tx('f', '2026-06-01', 100, { currency: 'USD' }),
      tx('g', '2026-06-01', 100, { debtId: 'other' }),
      tx('h', '2026-06-01', 100, { kind: 'income' }),
    ]);
    expect(linkableTx(s, debt).map((x) => x.id)).toEqual(['e', 'c', 'b', 'a', 'd']);
  });
});

describe('linkFields', () => {
  it('adds the recurring link of the period like a recorded payment', () => {
    const s = state([tx('a', '2026-05-07', 100)], { r1: { id: 'r1', name: 'Loan', kind: 'expense', amount: 100, currency: 'EUR', dayOfMonth: 5, fromPeriod: '2026-03', toPeriod: '2027-02', debtId: 'd1' } });
    expect(linkFields(s, 'd1', s.tx.a)).toEqual({ debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-05' });
  });
  it('keeps a recurring link the transaction already has, and links nothing when the period is settled', () => {
    const rec = { r1: { id: 'r1', name: 'Loan', kind: 'expense' as const, amount: 100, currency: 'EUR', dayOfMonth: 5, fromPeriod: '2026-03', debtId: 'd1' } };
    const s = state([tx('a', '2026-05-07', 100, { recurringId: 'rx', recurringPeriod: '2026-05' }), tx('b', '2026-05-09', 100, { recurringId: 'r1', recurringPeriod: '2026-05', debtId: 'd1' }), tx('c', '2026-05-10', 100)], rec);
    expect(linkFields(s, 'd1', s.tx.a)).toEqual({ debtId: 'd1' });
    expect(linkFields(s, 'd1', s.tx.c)).toEqual({ debtId: 'd1' });
  });
});

describe('unlinkedRecord', () => {
  const rec = { r1: { id: 'r1', name: 'Loan', kind: 'expense' as const, amount: 100, currency: 'EUR', dayOfMonth: 5, fromPeriod: '2026-03', debtId: 'd1' }, r2: { id: 'r2', name: 'Rent', kind: 'expense' as const, amount: 5, currency: 'EUR', dayOfMonth: 1, fromPeriod: '2026-03' } };
  it('drops debtId and the loan recurring link, keeps everything else', () => {
    const s = state([tx('a', '2026-05-07', 100, { debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-05', categoryId: 'c1', note: 'n', imported: true })], rec);
    expect(unlinkedRecord(s, s.tx.a, 'd1')).toEqual({ kind: 'expense', date: '2026-05-07', amount: 100, currency: 'EUR', enteredBy: 'u', categoryId: 'c1', note: 'n', imported: true });
  });
  it('keeps a recurring link that belongs to another item', () => {
    const s = state([tx('a', '2026-05-07', 100, { debtId: 'd1', recurringId: 'r2', recurringPeriod: '2026-05' })], rec);
    expect(unlinkedRecord(s, s.tx.a, 'd1')).toMatchObject({ recurringId: 'r2', recurringPeriod: '2026-05' });
    expect('debtId' in unlinkedRecord(s, s.tx.a, 'd1')).toBe(false);
  });
});
