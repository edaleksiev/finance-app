import { newId } from '../core/ids';
import type { DueItem } from '../domain/due';
import type { ID } from '../domain/types';
import type { ScreenEngine } from './ctx';

/**
 * "Paid" on a recurring due item: the same transaction the recurring screen records (linked to the template
 * and its period); an overdue item is paid today. Returns false when the item is not a recurring one.
 */
export async function recordPaid(engine: ScreenEngine, it: DueItem, today: string, userId: ID): Promise<boolean> {
  const rec = it.recurring;
  if (!rec || !it.periodKey) return false;
  await engine.record(it.spaceId, {
    op: 'put',
    type: 'tx',
    key: newId(),
    data: {
      kind: rec.kind,
      date: it.date < today ? today : it.date,
      amount: rec.amount,
      currency: rec.currency,
      ...(rec.kind === 'expense' && rec.categoryId ? { categoryId: rec.categoryId } : {}),
      ...(rec.debtId ? { debtId: rec.debtId } : {}),
      note: rec.name,
      recurringId: rec.id,
      recurringPeriod: it.periodKey,
      enteredBy: userId,
    },
  });
  return true;
}
