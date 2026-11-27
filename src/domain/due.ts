// Read-side helpers for the dashboard and calendar: the one implementation of "what is due" (aggregate.upcoming()
// delegates here), with the references the "Paid" action (recurring template + period) and the loan link (debt id) need.
import type { Currency, Minor } from '../core/money';
import { addDays, periodOf, shiftPeriod } from '../core/period';
import type { Spaces, UpcomingItem } from './aggregate';
import { unpaidSchedule } from './debts';
import { pendingRecurring } from './recurring';
import type { ID, Recurring } from './types';

/** How far back unpaid items are still listed as overdue (dashboard, calendar, upcoming()). */
export const OVERDUE_DAYS = 30;

export interface DueItem extends UpcomingItem {
  /** unique within the list */
  key: string;
  /** recurring items: the template and the period the payment belongs to */
  recurring?: Recurring;
  periodKey?: string;
  /** installments: the loan */
  debtId?: ID;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Unpaid recurring and installment dates from `today - 30 days` to `today + days`, oldest first. */
export function dueList(sp: Spaces, today: string, days: number): DueItem[] {
  const lo = addDays(today, -OVERDUE_DAYS);
  const hi = addDays(today, Math.max(0, days));
  const out: DueItem[] = [];
  for (const { id, state } of sp) {
    const sd = state.meta?.periodStartDay ?? 1;
    let p = periodOf(lo, sd);
    for (let guard = 0; guard < 400 && p.start <= hi; guard++) {
      for (const r of pendingRecurring(state, p)) {
        if (r.paid || r.rec.debtId || r.dueDate < lo || r.dueDate > hi) continue; // loans: listed as installments
        out.push({
          key: `r:${id}:${r.rec.id}:${p.key}`, date: r.dueDate, spaceId: id, kind: 'recurring', name: r.rec.name,
          amount: r.rec.amount, currency: r.rec.currency, kindIncome: r.rec.kind === 'income', recurring: r.rec, periodKey: p.key,
        });
      }
      p = shiftPeriod(p, 1, sd);
    }
    for (const debt of Object.values(state.debt)) {
      if (debt.closed) continue;
      for (const e of unpaidSchedule(state, debt.id, lo)) {
        if (e.date < lo || e.date > hi) continue;
        out.push({
          key: `d:${id}:${debt.id}:${e.date}`, date: e.date, spaceId: id, kind: 'installment', name: debt.name,
          amount: e.amount, currency: debt.currency, kindIncome: false, debtId: debt.id,
        });
      }
    }
  }
  return out.sort((a, b) => cmp(a.date, b.date) || cmp(a.spaceId, b.spaceId) || cmp(a.name, b.name));
}

/** The currency with the largest absolute balance; ties: EUR, then alphabetical. */
export function primaryCurrency(bal: Record<Currency, Minor>): Currency | undefined {
  const rank = (c: string) => (c === 'EUR' ? '' : c);
  return Object.keys(bal).sort((a, b) => Math.abs(bal[b]) - Math.abs(bal[a]) || cmp(rank(a), rank(b)))[0];
}
