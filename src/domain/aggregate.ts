import type { Currency, Minor } from '../core/money';
import { addDays, periodOf, shiftPeriod } from '../core/period';
import { pendingRecurring } from './recurring';
import { debtProgress, unpaidSchedule } from './debts';
import { balances } from './balances';
import type { ID, SpaceState, Tx } from './types';

export type Spaces = { id: ID; state: SpaceState }[];

export interface ScopeTotals {
  income: Minor;
  expense: Minor;
  /** exactly income - expense */
  savings: Minor;
  /** transfers with a counterpart outside the scope (internal ones excluded) */
  transferIn: Minor;
  transferOut: Minor;
  byCategoryName: Record<string, Minor>;
  byMember: Record<ID, { in: Minor; spent: Minor }>;
}

export interface UpcomingItem {
  date: string;
  spaceId: ID;
  kind: 'recurring' | 'installment';
  name: string;
  amount: Minor;
  currency: Currency;
  kindIncome: boolean;
}

const OVERDUE_DAYS = 30;

function zeros(sp: Spaces): string[] {
  const out = new Set<string>();
  for (const { state } of sp) for (const c of state.meta?.currencies ?? []) out.add(c);
  return [...out];
}

/** Per-currency balance of all spaces (internal transfers net to zero by themselves). */
export function scopeBalances(sp: Spaces, upTo: string): Record<Currency, Minor> {
  const out: Record<Currency, Minor> = {};
  for (const c of zeros(sp)) out[c] = 0;
  for (const { state } of sp) {
    for (const [c, v] of Object.entries(balances(state, upTo))) out[c] = (out[c] ?? 0) + v;
  }
  return out;
}

export function scopeTotals(sp: Spaces, from: string, to: string): Record<Currency, ScopeTotals> {
  const out: Record<Currency, ScopeTotals> = {};
  const get = (c: Currency): ScopeTotals => (out[c] ??= { income: 0, expense: 0, savings: 0, transferIn: 0, transferOut: 0, byCategoryName: {}, byMember: {} });
  for (const c of zeros(sp)) get(c);
  const ids = new Set(sp.map((s) => s.id));
  const inR = (d: string) => d >= from && d <= to;
  for (const { state } of sp) {
    for (const t of Object.values(state.tx)) {
      if (!inR(t.date)) continue;
      const r = get(t.currency);
      const m = (r.byMember[t.enteredBy] ??= { in: 0, spent: 0 });
      if (t.kind === 'income') {
        r.income += t.amount;
        r.savings += t.amount;
        m.in += t.amount;
      } else {
        r.expense += t.amount;
        r.savings -= t.amount;
        m.spent += t.amount;
        const name = (t.categoryId ? state.category[t.categoryId]?.name : undefined) ?? 'uncategorized';
        r.byCategoryName[name] = (r.byCategoryName[name] ?? 0) + t.amount;
      }
    }
    for (const t of Object.values(state.transfer)) {
      if (!inR(t.date) || ids.has(t.counterpartSpaceId)) continue; // internal: excluded
      const r = get(t.currency);
      if (t.direction === 'in') r.transferIn += t.amount; else r.transferOut += t.amount;
    }
  }
  return out;
}

const parseD = (s: string): [number, number, number] => {
  const [y, m, d] = s.split('-').map(Number);
  return [y, m, d];
};
const dow = (s: string) => { const [y, m, d] = parseD(s); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; }; // Mon=0
const mondayOf = (s: string) => addDays(s, -dow(s));
const p2 = (n: number) => String(n).padStart(2, '0');

function isoWeekKey(monday: string): string {
  const thu = addDays(monday, 3); // ISO year/week belong to the Thursday
  const [y] = parseD(thu);
  const [, tm, td] = parseD(thu);
  const dayOfYear = (Date.UTC(y, tm - 1, td) - Date.UTC(y, 0, 1)) / 86400000;
  return `${y}-W${p2(Math.floor(dayOfYear / 7) + 1)}`;
}

export function series(
  sp: Spaces, from: string, to: string, bucket: 'day' | 'week' | 'month', currency: Currency,
): { key: string; label: string; income: Minor; expense: Minor }[] {
  if (from > to) return [];
  const keyOf = (d: string): { key: string; label: string } => {
    if (bucket === 'day') return { key: d, label: d.slice(8, 10) };
    if (bucket === 'month') return { key: d.slice(0, 7), label: d.slice(5, 7) };
    const mon = mondayOf(d);
    return { key: isoWeekKey(mon), label: `${mon.slice(8, 10)}.${mon.slice(5, 7)}` };
  };
  const rows: { key: string; label: string; income: Minor; expense: Minor }[] = [];
  const idx = new Map<string, number>();
  let d = from;
  while (d <= to) {
    const k = keyOf(d);
    if (!idx.has(k.key)) { idx.set(k.key, rows.length); rows.push({ ...k, income: 0, expense: 0 }); }
    d = addDays(d, 1);
  }
  for (const { state } of sp) {
    for (const t of Object.values(state.tx)) {
      if (t.currency !== currency || t.date < from || t.date > to) continue;
      const row = rows[idx.get(keyOf(t.date).key)!];
      if (t.kind === 'income') row.income += t.amount; else row.expense += t.amount;
    }
  }
  return rows;
}

/** Unpaid recurring due dates and unpaid installments dated within [lo, hi]. */
function dueItems(sp: Spaces, lo: string, hi: string): UpcomingItem[] {
  const out: UpcomingItem[] = [];
  for (const { id, state } of sp) {
    const sd = state.meta?.periodStartDay ?? 1;
    // walk every period overlapping [lo, hi]
    let p = periodOf(lo, sd);
    for (let guard = 0; guard < 400 && p.start <= hi; guard++) {
      for (const r of pendingRecurring(state, p)) {
        if (r.paid || r.rec.debtId || r.dueDate < lo || r.dueDate > hi) continue; // debt-linked templates: covered by installments
        out.push({ date: r.dueDate, spaceId: id, kind: 'recurring', name: r.rec.name, amount: r.rec.amount, currency: r.rec.currency, kindIncome: r.rec.kind === 'income' });
      }
      p = shiftPeriod(p, 1, sd);
    }
    for (const debt of Object.values(state.debt)) {
      if (debt.closed) continue;
      for (const e of unpaidSchedule(state, debt.id, lo)) {
        if (e.date < lo || e.date > hi) continue;
        out.push({ date: e.date, spaceId: id, kind: 'installment', name: debt.name, amount: e.amount, currency: debt.currency, kindIncome: false });
      }
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function upcoming(sp: Spaces, today: string, days: number): UpcomingItem[] {
  return dueItems(sp, addDays(today, -OVERDUE_DAYS), addDays(today, Math.max(0, days)));
}

export function recent(sp: Spaces, n: number): { spaceId: ID; tx: Tx }[] {
  if (!(n > 0)) return [];
  const all: { spaceId: ID; tx: Tx }[] = [];
  for (const { id, state } of sp) for (const tx of Object.values(state.tx)) all.push({ spaceId: id, tx });
  all.sort((a, b) => (a.tx.date !== b.tx.date ? (a.tx.date < b.tx.date ? 1 : -1) : a.tx.id < b.tx.id ? 1 : a.tx.id > b.tx.id ? -1 : 0));
  return all.slice(0, Math.floor(n));
}

/** `due` lists unpaid recurring/installment items on every day of the range, including past days (no cutoff). */
export function dayEntries(
  sp: Spaces, from: string, to: string,
): Record<string, { txs: { spaceId: ID; tx: Tx }[]; due: UpcomingItem[] }> {
  const out: Record<string, { txs: { spaceId: ID; tx: Tx }[]; due: UpcomingItem[] }> = {};
  if (from > to) return out;
  for (let d = from; d <= to; d = addDays(d, 1)) out[d] = { txs: [], due: [] };
  for (const { id, state } of sp) {
    for (const tx of Object.values(state.tx)) if (tx.date >= from && tx.date <= to) out[tx.date].txs.push({ spaceId: id, tx });
  }
  for (const it of dueItems(sp, from, to)) out[it.date].due.push(it);
  return out;
}

export function remainingDebt(sp: Spaces, today: string): Record<Currency, Minor> {
  const out: Record<Currency, Minor> = {};
  for (const { state } of sp) {
    for (const debt of Object.values(state.debt)) {
      if (debt.closed) continue;
      out[debt.currency] = (out[debt.currency] ?? 0) + debtProgress(state, debt.id, today).remainingAmount;
    }
  }
  return out;
}
