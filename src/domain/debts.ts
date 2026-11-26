import type { Minor } from '../core/money';
import type { Debt, ID, SpaceState, Tx } from './types';

const dim = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Date in month (y, m + offset) on `day`, clamped to the month length. */
function monthDate(y: number, m: number, offset: number, day: number): string {
  const t = y * 12 + (m - 1) + offset;
  const ny = Math.floor(t / 12);
  const nm = (t % 12) + 1;
  return `${pad(ny, 4)}-${pad(nm)}-${pad(Math.min(day, dim(ny, nm)))}`;
}

export function scheduleDates(debt: Debt): string[] {
  const [y, m] = debt.firstDue.split('-').map(Number);
  const out: string[] = [];
  for (let i = 0; i < debt.count; i++) out.push(monthDate(y, m, i, debt.dueDay));
  return out;
}

export interface DebtProgress {
  paidCount: number;
  paidAmount: Minor;
  remainingAmount: Minor;
  remainingCount: number;
  nextDue?: string;
  estimatedEnd?: string;
  overdueCount: number;
  payments: Tx[];
}

export function debtProgress(s: SpaceState, debtId: ID, today: string): DebtProgress {
  const debt = s.debt[debtId];
  if (!debt) throw new Error('unknown debt');
  const payments = Object.values(s.tx)
    .filter((t) => t.kind === 'expense' && t.debtId === debtId)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const counted = payments.filter((t) => t.currency === debt.currency);
  const paidCount = counted.length;
  const paidAmount = counted.reduce((a, t) => a + t.amount, 0);
  const remainingAmount = Math.max(0, debt.total - paidAmount);
  const remainingCount = Math.max(0, debt.count - paidCount);
  const dates = scheduleDates(debt);
  const overdueCount = Math.max(0, dates.filter((d) => d < today).length - paidCount);
  let estimatedEnd: string | undefined;
  if (remainingCount > 0 && dates.length > 0) {
    const [y, m] = dates[dates.length - 1].split('-').map(Number);
    estimatedEnd = monthDate(y, m, overdueCount, debt.dueDay);
  }
  return {
    paidCount,
    paidAmount,
    remainingAmount,
    remainingCount,
    nextDue: remainingCount > 0 ? dates[paidCount] : undefined,
    estimatedEnd,
    overdueCount,
    payments,
  };
}

/** `note`: the translated label of payments made before the debt was entered. */
export function backfillPayments(debt: Debt, n: number, enteredBy: ID, note: string): Omit<Tx, 'id'>[] {
  const dates = scheduleDates(debt).slice(0, Math.max(0, n));
  return dates.map((date) => ({
    kind: 'expense' as const,
    date,
    amount: debt.installment,
    currency: debt.currency,
    note,
    enteredBy,
    debtId: debt.id,
  }));
}

/** Unpaid schedule entries; amounts sum to remainingAmount (last entry absorbs any difference). */
export function unpaidSchedule(s: SpaceState, debtId: ID, today: string): { date: string; amount: Minor }[] {
  const debt = s.debt[debtId];
  if (!debt) throw new Error('unknown debt');
  const prog = debtProgress(s, debtId, today);
  const dates = scheduleDates(debt);
  const out: { date: string; amount: Minor }[] = [];
  let left = prog.remainingAmount;
  for (let i = prog.paidCount; i < dates.length; i++) {
    const amount = i === dates.length - 1 ? left : Math.max(0, Math.min(debt.installment, left));
    left -= amount;
    if (amount > 0) out.push({ date: dates[i], amount });
  }
  return out;
}
