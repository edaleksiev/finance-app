import { periodOf } from '../core/period';
import type { ID, SpaceState } from './types';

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
