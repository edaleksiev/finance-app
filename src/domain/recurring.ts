import type { Period } from '../core/period';
import type { Recurring, SpaceState, Tx } from './types';

const pad = (n: number) => String(n).padStart(2, '0');

function dueDateIn(p: Period, dayOfMonth: number): string {
  const cands: string[] = [];
  const months = new Set([p.start.slice(0, 7), p.end.slice(0, 7)]);
  for (const ym of months) {
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    cands.push(`${ym}-${pad(Math.min(dayOfMonth, last))}`);
  }
  const inside = cands.find((d) => d >= p.start && d <= p.end);
  if (inside) return inside;
  const c = cands[cands.length - 1];
  return c < p.start ? p.start : c > p.end ? p.end : c;
}

export function pendingRecurring(
  s: SpaceState, p: Period,
): { rec: Recurring; dueDate: string; paid: boolean; paidTx?: Tx }[] {
  const txs = Object.values(s.tx);
  // A template linked to a debt that is closed or fully paid is finished. Paid amount is summed directly
  // (all payments, any date), so the check does not depend on today.
  const debtDone = (debtId: string | undefined): boolean => {
    const d = debtId ? s.debt[debtId] : undefined;
    if (!d) return false;
    if (d.closed) return true;
    const paid = txs.filter((t) => t.kind === 'expense' && t.debtId === d.id && t.currency === d.currency).reduce((a, t) => a + t.amount, 0);
    return paid >= d.total;
  };
  return Object.values(s.recurring)
    .filter((r) => r.fromPeriod <= p.key && (r.toPeriod === undefined || r.toPeriod >= p.key) && !debtDone(r.debtId))
    .map((rec) => {
      const paidTx = txs.find((t) => t.recurringId === rec.id && t.recurringPeriod === p.key);
      return { rec, dueDate: dueDateIn(p, rec.dayOfMonth), paid: !!paidTx, ...(paidTx ? { paidTx } : {}) };
    });
}
