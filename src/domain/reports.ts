import type { Currency, Minor } from '../core/money';
import { addDays, periodOf, shiftPeriod } from '../core/period';
import { scopeTotals, type Spaces } from './aggregate';
import type { ID } from './types';

/** Report ranges: calendar week (Mon–Sun), calendar month, pay period (one space), calendar year, custom. */
export type RangeKind = 'week' | 'month' | 'period' | 'year' | 'custom';
export const RANGE_KINDS: RangeKind[] = ['week', 'month', 'period', 'year', 'custom'];
export type Bucket = 'day' | 'week' | 'month';

export interface DateRange { from: string; to: string }

/** A custom range may cover at most 3 years. */
export const MAX_RANGE_DAYS = 3 * 365 + 1;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (d: unknown): d is string =>
  typeof d === 'string' && ISO.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

const dayNum = (s: string) => Math.round(Date.parse(s + 'T00:00:00Z') / 86_400_000);
/** Days in [from, to], both included. */
export const rangeDays = (r: DateRange) => dayNum(r.to) - dayNum(r.from) + 1;
const dow = (s: string) => (new Date(s + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
const mondayOf = (s: string) => addDays(s, -dow(s));
const monthEnd = (ym: string) => periodOf(`${ym}-01`, 1).end;
const prevMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + m - 2;
  return `${String(Math.floor(t / 12)).padStart(4, '0')}-${String((t % 12) + 1).padStart(2, '0')}`;
};

export type CustomError = 'invalid' | 'order' | 'tooLong';

/** Usable years of a custom range (a year typed digit by digit passes through dates like 0002-03-15). */
const yearOk = (d: string) => Number(d.slice(0, 4)) >= 2000 && Number(d.slice(0, 4)) <= 2100;

/** Validates a custom range: real dates in the years 2000–2100, from <= to, at most MAX_RANGE_DAYS days. */
export function checkCustom(from: unknown, to: unknown): CustomError | null {
  if (!isIsoDate(from) || !isIsoDate(to) || !yearOk(from) || !yearOk(to)) return 'invalid';
  if (from > to) return 'order';
  if (rangeDays({ from, to }) > MAX_RANGE_DAYS) return 'tooLong';
  return null;
}

/** The dates of a preset range around `today`; `startDay` is the pay-period start day of the single space. */
export function presetRange(kind: Exclude<RangeKind, 'custom'>, today: string, startDay = 1): DateRange {
  if (kind === 'week') {
    const from = mondayOf(today);
    return { from, to: addDays(from, 6) };
  }
  if (kind === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
  if (kind === 'period') {
    const p = periodOf(today, startDay);
    return { from: p.start, to: p.end };
  }
  return { from: `${today.slice(0, 7)}-01`, to: monthEnd(today.slice(0, 7)) };
}

/** Earliest usable year of a navigated report range (matches custom dates). */
const MIN_FROM = '2000-01-01';

function shifted(kind: Exclude<RangeKind, 'custom'>, today: string, startDay: number, o: number): DateRange {
  if (o === 0) return presetRange(kind, today, startDay);
  if (kind === 'week') {
    const from = addDays(mondayOf(today), 7 * o);
    return { from, to: addDays(from, 6) };
  }
  if (kind === 'year') {
    const y = String(Number(today.slice(0, 4)) + o).padStart(4, '0');
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  const sd = kind === 'period' ? startDay : 1;
  const p = shiftPeriod(periodOf(today, sd), o, sd);
  return { from: p.start, to: p.end };
}

/** Parses the `o` URL value: an integer <= 0 (anything else, including future offsets, is 0). */
export function parseOffset(v: unknown): number {
  if (typeof v !== 'string' || !/^-\d{1,6}$/.test(v)) return 0;
  const n = Number(v);
  return n < 0 ? n : 0;
}

/**
 * The earliest offset (<= 0) whose range still starts on or after 2000-01-01, computed directly (no stepping).
 * Months and pay periods: the month count back to 2000-01, then one step later if that period starts in 1999
 * (pay periods starting after the 1st begin in the month before their key).
 */
export function minOffset(kind: Exclude<RangeKind, 'custom'>, today: string, startDay = 1): number {
  let o: number;
  if (kind === 'year') o = 2000 - Number(today.slice(0, 4));
  else if (kind === 'week') o = -Math.floor((dayNum(mondayOf(today)) - dayNum(MIN_FROM)) / 7);
  else {
    const sd = kind === 'period' ? startDay : 1;
    const [y, m] = periodOf(today, sd).key.split('-').map(Number);
    o = -((y - 2000) * 12 + (m - 1));
    if (shifted(kind, today, startDay, o).from < MIN_FROM) o += 1;
  }
  return Math.min(0, o);
}

/**
 * The preset range moved `offset` steps (week / month / pay period / year) into the past. A positive offset counts as 0;
 * one that would reach before the year 2000 is clamped to the earliest range (`minOffset`). Returns the offset actually used.
 */
export function shiftedRange(kind: Exclude<RangeKind, 'custom'>, today: string, startDay = 1, offset = 0): { range: DateRange; offset: number } {
  const o = Math.max(Math.min(0, Math.trunc(offset) || 0), minOffset(kind, today, startDay));
  return { range: shifted(kind, today, startDay, o), offset: o };
}

/**
 * The range to compare with: the previous week / month / pay period / year; for a custom range the same number
 * of days right before it.
 */
export function previousRange(kind: RangeKind, r: DateRange, startDay = 1): DateRange {
  if (kind === 'week') return { from: addDays(r.from, -7), to: addDays(r.to, -7) };
  if (kind === 'month') {
    const ym = prevMonth(r.from.slice(0, 7));
    return { from: `${ym}-01`, to: monthEnd(ym) };
  }
  if (kind === 'year') {
    const y = String(Number(r.from.slice(0, 4)) - 1).padStart(4, '0');
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  if (kind === 'period') {
    const p = shiftPeriod(periodOf(r.from, startDay), -1, startDay);
    return { from: p.start, to: p.end };
  }
  const n = rangeDays(r);
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

/** Chart buckets: days up to 31 days, weeks up to 16 weeks, otherwise months. */
export function bucketFor(r: DateRange): Bucket {
  const n = rangeDays(r);
  if (n <= 31) return 'day';
  if (n <= 16 * 7) return 'week';
  return 'month';
}

/** Change in percent, rounded; null when there is nothing to compare with (previous value 0). */
export function deltaPct(cur: Minor, prev: Minor): number | null {
  if (!(prev > 0) || !Number.isFinite(cur)) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

export interface YoyPoint {
  /** month number 1..12 */
  month: number;
  current: Minor;
  previous: Minor;
}

/** Year over year: income or expenses per month of `year` and of the year before (always 12 points each). */
export function yearOverYear(sp: Spaces, year: number, currency: Currency, kind: 'income' | 'expense'): YoyPoint[] {
  const out: YoyPoint[] = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, current: 0, previous: 0 }));
  const y = String(year).padStart(4, '0');
  const py = String(year - 1).padStart(4, '0');
  for (const { state } of sp) {
    for (const t of Object.values(state.tx)) {
      if (t.currency !== currency || t.kind !== kind) continue;
      const ty = t.date.slice(0, 4);
      if (ty !== y && ty !== py) continue;
      const m = Number(t.date.slice(5, 7));
      if (!(m >= 1 && m <= 12)) continue;
      if (ty === y) out[m - 1].current += t.amount;
      else out[m - 1].previous += t.amount;
    }
  }
  return out;
}

export interface CategoryRow { name: string; amount: Minor; share: number; previous: Minor; delta: number | null }

/** Expense categories (by name, across spaces) of the range with share and change against `prev`. */
export function categoryRows(sp: Spaces, r: DateRange, prev: DateRange, currency: Currency): CategoryRow[] {
  const cur = scopeTotals(sp, r.from, r.to)[currency];
  const before = scopeTotals(sp, prev.from, prev.to)[currency];
  const a = cur?.byCategoryName ?? {};
  const b = before?.byCategoryName ?? {};
  const total = cur?.expense ?? 0;
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => (a[n] ?? 0) > 0 || (b[n] ?? 0) > 0);
  return names
    .map((name) => {
      const amount = a[name] ?? 0;
      const previous = b[name] ?? 0;
      return { name, amount, previous, share: total > 0 ? Math.round((amount / total) * 1000) / 10 : 0, delta: deltaPct(amount, previous) };
    })
    .sort((x, y) => y.amount - x.amount || y.previous - x.previous || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

export interface MemberRow { userId: ID; name: string; income: Minor; expense: Minor; share: number }

/**
 * Income and expenses per member of the scope's spaces (names from the spaces' member lists). Entries by
 * anyone who is not a member of a scope space are summed into `others` (no name is shown for them).
 */
export function memberRows(sp: Spaces, r: DateRange, currency: Currency): { rows: MemberRow[]; others: { income: Minor; expense: Minor } | null } {
  const tot = scopeTotals(sp, r.from, r.to)[currency];
  const by = tot?.byMember ?? {};
  const names = new Map<ID, string>();
  for (const { state } of sp) for (const m of state.meta?.members ?? []) if (!names.has(m.userId)) names.set(m.userId, m.displayName);
  const total = tot?.expense ?? 0;
  const rows: MemberRow[] = [...names].map(([userId, name]) => {
    const v = by[userId] ?? { in: 0, spent: 0 };
    return { userId, name, income: v.in, expense: v.spent, share: total > 0 ? Math.round((v.spent / total) * 1000) / 10 : 0 };
  });
  rows.sort((x, y) => y.expense - x.expense || y.income - x.income || x.name.localeCompare(y.name));
  let others: { income: Minor; expense: Minor } | null = null;
  for (const [id, v] of Object.entries(by)) {
    if (names.has(id)) continue;
    others ??= { income: 0, expense: 0 };
    others.income += v.in;
    others.expense += v.spent;
  }
  return { rows, others };
}

/** Calendar months touching [from, to], clipped to the range (for the Excel summary columns). */
export function monthSlices(r: DateRange): { key: string; start: string; end: string }[] {
  const out: { key: string; start: string; end: string }[] = [];
  let ym = r.from.slice(0, 7);
  for (let i = 0; i < 40 && ym <= r.to.slice(0, 7); i++) {
    const end = monthEnd(ym);
    out.push({ key: ym, start: `${ym}-01` < r.from ? r.from : `${ym}-01`, end: end > r.to ? r.to : end });
    const [y, m] = ym.split('-').map(Number);
    ym = m === 12 ? `${String(y + 1).padStart(4, '0')}-01` : `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}`;
  }
  return out;
}
