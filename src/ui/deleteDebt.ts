import { periodOf, shiftPeriod, todayISO } from '../core/period';
import type { Event, ID, Recurring, SpaceState } from '../domain/types';
import type { ScreenEngine } from './ctx';

export type DeleteDebtMode = 'keep' | 'delete';

type Step = { op: Event['op']; type: 'tx' | 'recurring' | 'debt'; key: ID };

/** The work still to do for deleting `debtId`, read from the current state: payments, then recurring items, then the loan. */
function plan(engine: ScreenEngine, spaceId: ID, debtId: ID, mode: DeleteDebtMode): Step[] {
  const s = engine.state(spaceId);
  const byId = (a: { id: ID }, b: { id: ID }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [
    ...Object.values(s.tx).filter((x) => x.debtId === debtId).sort(byId).map((x): Step => ({ op: mode === 'keep' ? 'put' : 'del', type: 'tx', key: x.id })),
    ...Object.values(s.recurring).filter((r) => r.debtId === debtId).sort(byId).map((r): Step => ({ op: 'put', type: 'recurring', key: r.id })),
    ...(s.debt[debtId] ? [{ op: 'del', type: 'debt', key: debtId } as Step] : []),
  ];
}

/** Last period a kept recurring item of a deleted loan may run: the one before the current period (same keys as fromPeriod/toPeriod). */
export function keptRecurringEnd(today: string, startDay: number): string {
  return shiftPeriod(periodOf(today, startDay), -1, startDay).key;
}

/** The period key before `key` ("2026-01" → "2025-12"). */
const prevKey = (key: string): string => {
  const [y, m] = key.split('-').map(Number);
  return m === 1 ? `${String(y - 1).padStart(4, '0')}-12` : `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`;
};

/**
 * End of a kept recurring item of a deleted loan, from the current state (after the payment steps): the earliest of its
 * own end, the period before the current one and the last period a transaction still settles. Payments without the
 * recurring link (imported with the loan only, a second payment in a period) settle nothing, so the periods they paid
 * must not come back as unpaid: the item ends at its last settled period. With no settled period it is made inert:
 * it ends in the period before it starts. Never extended.
 */
export function keptRecurringTo(s: SpaceState, rec: Recurring, last: string): string {
  let to = rec.toPeriod !== undefined && rec.toPeriod < last ? rec.toPeriod : last;
  let settled: string | undefined;
  for (const x of Object.values(s.tx)) {
    if (x.recurringId === rec.id && x.recurringPeriod && (settled === undefined || x.recurringPeriod > settled)) settled = x.recurringPeriod;
  }
  if (settled === undefined) return prevKey(rec.fromPeriod);
  if (settled < to) to = settled;
  return to;
}

/**
 * Deletes a loan safely. In order: each payment (a transaction with this `debtId`) is either kept as a normal expense
 * (`put` without `debtId` only, a patch cannot remove fields; its recurring link stays, so settled periods stay paid) or
 * deleted; each recurring item of the loan is kept as a normal one (`put` without `debtId`) and ended (`keptRecurringTo`), so the
 * deleted loan's installments do not come back as due; the loan goes last.
 * Stops at the first failure (`failedAt` = index of the failed step). Calling it again recomputes the remaining work
 * from the current state, so a retry continues where the last run stopped and never repeats a finished step.
 */
export async function deleteDebt(
  engine: ScreenEngine,
  spaceId: ID,
  debtId: ID,
  mode: DeleteDebtMode,
  onProgress?: (done: number, total: number) => void,
  today: string = todayISO(),
): Promise<{ done: number; total: number; failedAt: number | null }> {
  const steps = plan(engine, spaceId, debtId, mode);
  const startDay = engine.state(spaceId).meta?.periodStartDay ?? 1;
  const lastKey = keptRecurringEnd(today, startDay);
  let done = 0;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    try {
      const s = engine.state(spaceId); // fresh: the record may have changed since the plan was made
      if (st.type === 'tx') {
        const tx = s.tx[st.key];
        if (tx && tx.debtId === debtId) {
          if (st.op === 'del') await engine.record(spaceId, { op: 'del', type: 'tx', key: st.key });
          else {
            // only debtId goes: the recurring link stays, so the periods it settled stay paid for the kept recurring item
            const { id: _id, debtId: _d, ...data } = tx;
            await engine.record(spaceId, { op: 'put', type: 'tx', key: st.key, data });
          }
        }
      } else if (st.type === 'recurring') {
        const rec = s.recurring[st.key];
        if (rec && rec.debtId === debtId) {
          const { id: _id, debtId: _d, ...data } = rec;
          await engine.record(spaceId, { op: 'put', type: 'recurring', key: st.key, data: { ...data, toPeriod: keptRecurringTo(s, rec, lastKey) } });
        }
      } else if (s.debt[debtId]) {
        await engine.record(spaceId, { op: 'del', type: 'debt', key: debtId });
      }
    } catch {
      return { done, total: steps.length, failedAt: i };
    }
    done++;
    onProgress?.(done, steps.length);
  }
  return { done, total: steps.length, failedAt: null };
}
