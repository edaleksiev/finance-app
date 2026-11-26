import { describe, expect, it } from 'vitest';
import type { Period } from '../../src/core/period';
import { avgRate, exchangeRates, sendCalculator } from '../../src/domain/fx';
import type { SpaceState } from '../../src/domain/types';

const period: Period = { key: '2026-11', start: '2026-10-26', end: '2026-11-25' };
const base = (): SpaceState => ({
  category: {}, tx: {}, transfer: {}, exchange: {}, recurring: {}, user: {}, invite: {},
  debt: {
    a: { id: 'a', name: 'A', currency: 'TRY', total: 1000, installment: 500, count: 2, firstDue: '2026-11-10', dueDay: 10 },
    b: { id: 'b', name: 'B', currency: 'TRY', total: 1000, installment: 500, count: 2, firstDue: '2026-11-20', dueDay: 20 },
  },
});
const run = (s: SpaceState, sendAmount: number, rate: number) =>
  sendCalculator(s, { sendAmount, rate, from: 'EUR', to: 'TRY', period, today: '2026-11-01' });

describe('fx', () => {
  it('rates and weighted average', () => {
    const s = base();
    s.exchange.x1 = { id: 'x1', date: '2026-11-02', fromAmount: 100, fromCurrency: 'EUR', toAmount: 3000, toCurrency: 'TRY', enteredBy: 'u' };
    s.exchange.x2 = { id: 'x2', date: '2026-11-01', fromAmount: 300, fromCurrency: 'EUR', toAmount: 12000, toCurrency: 'TRY', enteredBy: 'u' };
    s.exchange.x3 = { id: 'x3', date: '2026-09-01', fromAmount: 300, fromCurrency: 'EUR', toAmount: 1, toCurrency: 'TRY', enteredBy: 'u' };
    expect(exchangeRates(s, period, 'EUR', 'TRY')).toEqual([{ date: '2026-11-01', rate: 40 }, { date: '2026-11-02', rate: 30 }]);
    expect(avgRate(s, period, 'EUR', 'TRY')).toBe(37.5);
    expect(avgRate(s, period, 'TRY', 'EUR')).toBeUndefined();
  });
  it('covers first due only, exact shortfall', () => {
    const r = run(base(), 10, 50); // 500 converted
    expect(r.converted).toBe(500);
    expect(r.available).toBe(500);
    expect(r.due.map((d) => [d.name, d.covered])).toEqual([['A', true], ['B', false]]);
    expect(r.shortfall).toBe(500);
    expect(r.surplus).toBe(0);
  });
  it('rounds half-up with decimal rate', () => {
    expect(run(base(), 1000, 35.4321).converted).toBe(35432);
    expect(run(base(), 10, 0.15).converted).toBe(2); // 1.5 -> 2
    expect(run(base(), 1, 2.5).converted).toBe(3);
  });
  it('surplus, overdue before period, cap on last installment, closed ignored', () => {
    const s = base();
    s.debt.a.firstDue = '2026-09-10'; // Sep, Oct overdue; last (Oct) capped
    s.debt.b.closed = true;
    const r = run(s, 100, 100);
    expect(r.due.map((d) => d.dueDate)).toEqual(['2026-09-10', '2026-10-10']);
    expect(r.shortfall).toBe(0);
    expect(r.surplus).toBe(10000 - 1000);
  });
});
