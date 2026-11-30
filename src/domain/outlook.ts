// Read-side outlook helpers for the dashboard and transactions screens: carry-over and "expected left at period end".
import type { Currency, Minor } from '../core/money';
import { addDays } from '../core/period';
import { scopeBalances, type Spaces } from './aggregate';
import { dueList } from './due';

const dayNum = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

/** Balance per currency at the day before `rangeStart` (may be negative). */
export function carryOver(sp: Spaces, rangeStart: string): Record<Currency, Minor> {
  return scopeBalances(sp, addDays(rangeStart, -1));
}

/**
 * Balance of everything recorded up to period.end (incl. entries dated later than today inside the period) minus unpaid expenses/installments plus unpaid incomes due in [period.start, period.end]
 * (overdue items dated inside the period count). No spending-pace extrapolation.
 */
export function expectedLeft(
  sp: Spaces,
  period: { start: string; end: string },
  today: string,
  currency: Currency,
): { recordedAtEnd: Minor; unpaidOut: Minor; unpaidIn: Minor; expected: Minor } {
  const recordedAtEnd = scopeBalances(sp, period.end)[currency] ?? 0;
  const days = Math.max(0, dayNum(period.end) - dayNum(today));
  let unpaidOut = 0;
  let unpaidIn = 0;
  for (const i of dueList(sp, today, days)) {
    if (i.currency !== currency || i.date < period.start || i.date > period.end) continue;
    if (i.kindIncome) unpaidIn += i.amount;
    else unpaidOut += i.amount;
  }
  return { recordedAtEnd, unpaidOut, unpaidIn, expected: recordedAtEnd - unpaidOut + unpaidIn };
}
