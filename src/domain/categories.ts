import type { Currency } from '../core/money';
import { shiftPeriod, type Period } from '../core/period';
import { periodTotals, type TotalsByCategory } from './balances';
import type { SpaceState } from './types';

/** Expense totals per category for n periods ending at p, oldest first. */
export function categoryHistory(
  s: SpaceState, p: Period, n: number, startDay: number, currency: Currency,
): { periodKey: string; byCategory: TotalsByCategory }[] {
  const out: { periodKey: string; byCategory: TotalsByCategory }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const q = shiftPeriod(p, -i, startDay);
    out.push({ periodKey: q.key, byCategory: periodTotals(s, q, currency).byCategory });
  }
  return out;
}
