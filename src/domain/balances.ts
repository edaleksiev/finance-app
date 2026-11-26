import type { Currency, Minor } from '../core/money';
import type { SpaceState } from './types';

/** Per-currency balance of all movements dated <= upTo (inclusive; all if omitted). */
export function balances(s: SpaceState, upTo?: string): Record<Currency, Minor> {
  const out: Record<Currency, Minor> = {};
  const add = (c: Currency, v: Minor) => { out[c] = (out[c] ?? 0) + v; };
  const ok = (d: string) => upTo === undefined || d <= upTo;
  for (const t of Object.values(s.tx)) if (ok(t.date)) add(t.currency, t.kind === 'income' ? t.amount : -t.amount);
  for (const t of Object.values(s.transfer)) if (ok(t.date)) add(t.currency, t.direction === 'in' ? t.amount : -t.amount);
  for (const x of Object.values(s.exchange)) {
    if (!ok(x.date)) continue;
    add(x.fromCurrency, -x.fromAmount);
    add(x.toCurrency, x.toAmount);
  }
  return out;
}

export type TotalsByCategory = Record<string, Minor>;

export interface PeriodTotals {
  income: Minor;
  expense: Minor;
  transferIn: Minor;
  transferOut: Minor;
  byCategory: TotalsByCategory;
  byDay: Record<string, Minor>;
  byMember: Record<string, { in: Minor; spent: Minor }>;
}

export function periodTotals(s: SpaceState, p: { start: string; end: string }, currency: Currency): PeriodTotals {
  const r: PeriodTotals = { income: 0, expense: 0, transferIn: 0, transferOut: 0, byCategory: {}, byDay: {}, byMember: {} };
  const inP = (d: string) => d >= p.start && d <= p.end;
  const member = (id: string) => (r.byMember[id] ??= { in: 0, spent: 0 });
  for (const t of Object.values(s.tx)) {
    if (t.currency !== currency || !inP(t.date)) continue;
    if (t.kind === 'income') {
      r.income += t.amount;
      member(t.enteredBy).in += t.amount;
    } else {
      r.expense += t.amount;
      member(t.enteredBy).spent += t.amount;
      const k = t.categoryId ?? 'uncategorized';
      r.byCategory[k] = (r.byCategory[k] ?? 0) + t.amount;
      r.byDay[t.date] = (r.byDay[t.date] ?? 0) + t.amount;
    }
  }
  for (const t of Object.values(s.transfer)) {
    if (t.currency !== currency || !inP(t.date)) continue;
    if (t.direction === 'in') {
      r.transferIn += t.amount;
      member(t.enteredBy).in += t.amount;
    } else r.transferOut += t.amount;
  }
  return r;
}
