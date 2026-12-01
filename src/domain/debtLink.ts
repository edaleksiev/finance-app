import { periodOf } from '../core/period';
import type { Debt, ID, SpaceState, Tx } from './types';

/**
 * Link of a debt payment dated `date` to the debt's recurring item: the active template of that period, unless
 * a payment already settled it. Empty when there is nothing to link.
 */
export function debtRecurringLink(state: SpaceState, debtId: ID, date: string): { recurringId?: ID; recurringPeriod?: string } {
  const key = periodOf(date, state.meta?.periodStartDay ?? 1).key;
  const rec = Object.values(state.recurring).find(
    (r) => r.debtId === debtId && r.fromPeriod <= key && (r.toPeriod === undefined || r.toPeriod >= key),
  );
  if (!rec || Object.values(state.tx).some((x) => x.recurringId === rec.id && x.recurringPeriod === key)) return {};
  return { recurringId: rec.id, recurringPeriod: key };
}


/**
 * Expense transactions that may be linked to `debt`: same currency, not linked to any loan yet. Order: amount equal to
 * the installment first, then dated on or after the first due date, then newest first (id as the last tie-break).
 */
export function linkableTx(state: SpaceState, debt: Debt): Tx[] {
  const rank = (x: Tx) => (x.amount === debt.installment ? 0 : 2) + (x.date >= debt.firstDue ? 0 : 1);
  return Object.values(state.tx)
    .filter((x) => x.kind === 'expense' && !x.debtId && x.currency === debt.currency)
    .sort((a, b) => rank(a) - rank(b) || (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/**
 * Fields a link adds to the transaction (`patch` data): the debt plus the recurring link a recorded payment gets.
 * A transaction that already settles some recurring item keeps that link. Applying it twice is harmless.
 */
export function linkFields(state: SpaceState, debtId: ID, tx: Tx): { debtId: ID; recurringId?: ID; recurringPeriod?: string } {
  return { debtId, ...(tx.recurringId ? {} : debtRecurringLink(state, debtId, tx.date)) };
}

/**
 * The transaction as it is after unlinking, for a `put` (a patch cannot remove fields): without `debtId`, and without
 * the recurring link when that points to a recurring item of this same debt (the link the loan flow added). Everything
 * else, including the category, stays. `id` is left out: the key carries it.
 */
export function unlinkedRecord(state: SpaceState, tx: Tx, debtId: ID): Omit<Tx, 'id'> {
  const { id: _id, debtId: _d, ...rest } = tx;
  if (rest.recurringId && state.recurring[rest.recurringId]?.debtId === debtId) {
    delete rest.recurringId;
    delete rest.recurringPeriod;
  }
  return rest;
}
