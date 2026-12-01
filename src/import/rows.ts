import { parseAmount, type Minor } from '../core/money';
import type { Category, ID, SpaceState, Tx } from '../domain/types';
import type { ScreenEngine } from '../ui/ctx';
import { deterministicId, type Cell, type CommitResult } from './excel';

/** Column indices (0-based) of a transaction list; `headerRow` is the row holding the column names. */
export interface RowColumns { headerRow: number; date: number; amount: number; note: number | null; currency: number | null; category: number | null }

/** One usable data row. `amount` is signed (negative = expense); `category` is '' when the file has none. */
export interface ParsedRow { row: number; date: string; amount: Minor; currency: string | null; note: string; category: string }
export type SkipReason = 'noDate' | 'noAmount' | 'zero';

export type CategoryChoice = { kind: 'existing'; id: ID } | { kind: 'new'; name: string } | { kind: 'income' } | { kind: 'skip' };

export type RowTxData = Omit<Tx, 'id'>;
export interface RowRecord {
  /** record id = deterministicId(seed) (or of seed + '#n' when the key was deleted before) */
  seed: string;
  data: RowTxData;
  /** name of a category to create (or reuse by name) at commit time; its id becomes data.categoryId */
  newCategory?: string;
}
/** Signed sums: `income` ≥ 0, `expense` ≤ 0, net = income + expense. One bucket per month and currency. */
export interface RowMonth { key: string; currency: string; count: number; income: Minor; expense: Minor }
export interface RowPlan {
  records: RowRecord[];
  /** rows whose currency is not one of the target space's currencies */
  skippedCurrency: ParsedRow[];
  months: RowMonth[];
  /** per currency, never summed across currencies */
  totals: Record<string, { income: Minor; expense: Minor; count: number }>;
}

const MAX_HEADER_SCAN = 20;
const MAX_TOMBSTONE_RETRIES = 5;
/** neutral icon/colour of the default "Other" category */
const NEW_CATEGORY_LOOK = { icon: '📦', color: '#78909c' };

/** Lower-case, strip diacritics (ä→a, ç→c, ı→i) so header words match in any case/spelling. */
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');

const WORDS = {
  date: ['date', 'datum', 'tarih', 'buchungstag', 'valuta'],
  amount: ['amount', 'betrag', 'tutar'],
  currency: ['currency', 'währung', 'waehrung', 'para birimi'],
  category: ['category', 'kategorie', 'kategori'],
  note: ['description', 'note', 'verwendungszweck', 'açıklama', 'aciklama', 'beschreibung', 'text'],
};
type Field = keyof typeof WORDS;
const FOLDED = Object.fromEntries(Object.entries(WORDS).map(([k, ws]) => [k, ws.map(fold)])) as Record<Field, string[]>;

const textOf = (c: Cell | undefined): string => {
  if (c === null || c === undefined) return '';
  if (c instanceof Date) return dateCellDay(c) ?? '';
  return String(c).trim();
};

const MAX_CONFIRM_ROWS = 5;
const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A header word matches at the start of a word of the cell ("Amount (EUR)", "Para birimi"), never inside one ("update"). */
/** German compounds ("Buchungsdatum", "Zahlungsbetrag", "Buchungstext") also match when the German word ends the word. */
const SUFFIX_WORDS: Record<Field, string[]> = { date: ['datum'], amount: ['betrag'], currency: [], category: [], note: ['ungstext', 'zweck'] };
const WORD_RE = Object.fromEntries(
  Object.entries(FOLDED).map(([k, ws]) => {
    const suf = SUFFIX_WORDS[k as Field];
    const start = `(?:^|[^\\p{L}\\p{N}])(?:${ws.map(escapeRe).join('|')})`;
    const end = suf.length ? `|(?<=\\p{L}{3})(?:${suf.map(escapeRe).join('|')})(?![\\p{L}\\p{N}])` : '';
    return [k, new RegExp(start + end, 'u')];
  }),
) as Record<Field, RegExp>;

/** value-date column names (preferred last: the booking date is the transaction's date) */
const VALUE_DATE_RE = /(?:^|[^\p{L}\p{N}])(?:valuta|wertstellung|value)/u;

function headerCandidate(row: Cell[] | undefined): Omit<RowColumns, 'headerRow'> | null {
  const cells = (row ?? []).map((c) => (typeof c === 'string' ? fold(c.trim()) : ''));
  const used = new Set<number>();
  const find = (f: Field, only: (t: string) => boolean = () => true): number | null => {
    const i = cells.findIndex((t, i) => t !== '' && !used.has(i) && WORD_RE[f].test(t) && only(t));
    if (i < 0) return null;
    used.add(i);
    return i;
  };
  // order matters: specific columns claim their cell before the broader note words ("text") can
  const date = find('date', (t) => !VALUE_DATE_RE.test(t)) ?? find('date'); // booking date before value date
  const amount = find('amount');
  if (date === null || amount === null) return null;
  const currency = find('currency');
  const category = find('category');
  const note = find('note');
  return { date, amount, note, currency, category };
}

/**
 * Finds the header row (first ~20 rows) holding a date-like and an amount-like column name, confirmed by a data row
 * below it (within a few rows, before any further header-like row) with a valid date and amount in those columns.
 */
export function detectRowColumns(rows: Cell[][]): RowColumns | null {
  for (let r = 0; r < Math.min(rows.length, MAX_HEADER_SCAN); r++) {
    const c = headerCandidate(rows[r]);
    if (!c) continue;
    for (let k = r + 1; k < Math.min(rows.length, r + 1 + MAX_CONFIRM_ROWS); k++) {
      if (headerCandidate(rows[k])) break; // a title row above the real header
      if (rowDate(rows[k]?.[c.date]) && rowAmount(rows[k]?.[c.amount]) !== null) return { headerRow: r, ...c };
    }
  }
  return null;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function validYmd(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/**
 * The reader returns date cells as UTC instants of the sheet's wall-clock value, so the calendar day is the UTC day
 * (rounded to the minute against serial rounding); local parts would shift it by the device's time zone.
 */
function dateCellDay(c: Date): string | null {
  const t = c.getTime();
  if (Number.isNaN(t)) return null;
  const d = new Date(Math.round(t / 60000) * 60000);
  return validYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Date cell, 'YYYY-MM-DD', 'DD.MM.YYYY', 'DD/MM/YYYY' or the same with a two-digit year (20yy) (a trailing time is ignored).
 * Slash dates are read day-first, as in the en/tr/de bank files this import is for (never US month-first).
 */
export function rowDate(c: Cell | undefined): string | null {
  if (c instanceof Date) return dateCellDay(c);
  if (typeof c !== 'string') return null;
  const s = c.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:\s.*)?$/.exec(s);
  if (m) return validYmd(+m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{2})(?:\s.*)?$/.exec(s); // two-digit year: 20yy
  if (m) return validYmd(2000 + +m[3], +m[2], +m[1]);
  return null;
}

const CURRENCY_TOKEN = '([€$£₺]|EUR|USD|GBP|CHF|TRY|TL|JPY|CAD|AUD|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|RUB|CNY)';
const AMOUNT_RE = new RegExp(`^([-−+]?)${CURRENCY_TOKEN}?([-−+]?)([0-9.,]+)([-−]?)${CURRENCY_TOKEN}?([-−]?)$`, 'i');
const SYMBOL_CODE: Record<string, string> = { '€': 'EUR', $: 'USD', '£': 'GBP', '₺': 'TRY', TL: 'TRY' };
const codeOf = (tok: string | undefined) => (tok ? SYMBOL_CODE[tok.toUpperCase()] ?? tok.toUpperCase() : null);

/**
 * Signed minor units plus the currency written next to the number (ISO code: € EUR, $ USD, £ GBP, ₺/TL TRY, codes as-is; null when none).
 * Numbers as-is; strings like "-8,05", "1.234,56", "1,234.50", "−€8,05", "€ -8,05", "8,05-",
 * "EUR -1.234,56" or "(8,05)" (negative). Only a currency symbol/code may accompany the number ("Ref 12" → null).
 */
export function rowAmountCurrency(c: Cell | undefined): { amount: Minor; currency: string | null } | null {
  if (typeof c === 'number') return Number.isFinite(c) ? { amount: Math.round(c * 100), currency: null } : null;
  if (typeof c !== 'string') return null;
  let s = c.replace(/[\s\u00a0\u202f]/g, '');
  let paren = false;
  const p = /^\((.*)\)$/.exec(s);
  if (p) { paren = true; s = p[1]; }
  const m = AMOUNT_RE.exec(s);
  if (!m) return null;
  const signs = [m[1], m[3], m[5], m[7]].filter(Boolean);
  if (signs.length > 1 || (paren && signs.length)) return null;
  const v = parseAmount(m[4]);
  if (v === null) return null;
  const neg = paren || (signs.length === 1 && signs[0] !== '+');
  return { amount: neg ? -v || 0 : v, currency: codeOf(m[2] ?? m[6]) };
}

/** Signed minor units of an amount cell (see rowAmountCurrency). */
export function rowAmount(c: Cell | undefined): Minor | null {
  return rowAmountCurrency(c)?.amount ?? null;
}

const blank = (r: Cell[] | undefined) => !r || r.every((c) => textOf(c) === '');

/** Data rows below the header. Fully blank rows are ignored; others without a date / amount, or with 0, are skipped. */
export function parseRowSheet(rows: Cell[][], cols: RowColumns): { items: ParsedRow[]; skipped: { row: number; reason: SkipReason }[] } {
  const items: ParsedRow[] = [];
  const skipped: { row: number; reason: SkipReason }[] = [];
  const at = (r: Cell[], i: number | null) => (i === null ? undefined : r[i]);
  for (let row = cols.headerRow + 1; row < rows.length; row++) {
    const r = rows[row];
    if (blank(r)) continue;
    const date = rowDate(r[cols.date]);
    if (!date) { skipped.push({ row, reason: 'noDate' }); continue; }
    const am = rowAmountCurrency(r[cols.amount]);
    if (am === null) { skipped.push({ row, reason: 'noAmount' }); continue; }
    const amount = am.amount;
    if (amount === 0) { skipped.push({ row, reason: 'zero' }); continue; }
    const cur = textOf(at(r, cols.currency)).toUpperCase();
    // a currency column wins over a symbol/code written in the amount cell (should both be present and differ)
    items.push({ row, date, amount, currency: cur || am.currency, note: textOf(at(r, cols.note)), category: textOf(at(r, cols.category)) });
  }
  return { items, skipped };
}

/**
 * One line per distinct file category ('' = none), sorted by expense size, then name. Sums are per currency
 * (a row without a currency counts in `baseCurrency`), never across currencies; sorting uses the largest expense.
 */
export interface FileCategory { name: string; count: number; byCurrency: { currency: string; count: number; income: Minor; expense: Minor }[] }
export function fileCategories(items: ParsedRow[], baseCurrency = ''): FileCategory[] {
  const m = new Map<string, FileCategory>();
  for (const it of items) {
    const e = m.get(it.category) ?? { name: it.category, count: 0, byCurrency: [] };
    e.count++;
    const cur = it.currency ?? baseCurrency;
    let b = e.byCurrency.find((x) => x.currency === cur);
    if (!b) e.byCurrency.push((b = { currency: cur, count: 0, income: 0, expense: 0 }));
    b.count++;
    if (it.amount > 0) b.income += it.amount;
    else b.expense += it.amount;
    m.set(it.category, e);
  }
  for (const e of m.values()) e.byCurrency.sort((a, b) => (a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0));
  const big = (e: FileCategory) => Math.max(0, ...e.byCurrency.map((b) => Math.abs(b.expense)));
  return [...m.values()].sort((a, b) => big(b) - big(a) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const withCategory = (note: string, cat: string) => (!cat ? note : note ? `${note} (${cat})` : cat);

/**
 * Turns parsed rows into records for one space. Negative = expense, positive = income (income never gets a
 * categoryId; unless mapped to Income the file category name is appended to its note). Skip drops the rows.
 * An expense mapped to Income stays an uncategorised expense with the file category in its note.
 * A missing choice counts as "new category" with the file's name (no category when the name is empty).
 */
export function planRowImport(items: ParsedRow[], o: { spaceId: ID; currencies: string[]; baseCurrency: string; choices: Record<string, CategoryChoice>; enteredBy: ID }): RowPlan {
  const plan: RowPlan = { records: [], skippedCurrency: [], months: [], totals: {} };
  const occ = new Map<string, number>();
  const months = new Map<string, RowMonth>();
  for (const it of items) {
    const currency = it.currency ?? o.baseCurrency;
    // occurrence counts every row of the file, so mapping changes never shift the seeds of the others
    const base = `row|${o.spaceId}|${it.date}|${it.amount}|${currency}|${it.note}`;
    const n = (occ.get(base) ?? 0) + 1;
    occ.set(base, n);
    const choice: CategoryChoice = o.choices[it.category] ?? { kind: 'new', name: it.category };
    if (choice.kind === 'skip') continue;
    if (!o.currencies.includes(currency)) { plan.skippedCurrency.push(it); continue; }

    let categoryId: ID | undefined;
    let note = it.note;
    let newCategory: string | undefined;
    if (it.amount > 0 || choice.kind === 'income') {
      // income never carries a category; keep the file's category in the note unless it was mapped to Income
      if (it.amount <= 0 || choice.kind !== 'income') note = withCategory(it.note, it.category);
    } else if (choice.kind === 'existing') categoryId = choice.id;
    else if (choice.name.trim()) newCategory = choice.name.trim();
    const data: RowTxData = {
      kind: it.amount > 0 ? 'income' : 'expense', date: it.date, amount: Math.abs(it.amount), currency,
      ...(categoryId ? { categoryId } : {}), ...(note ? { note } : {}), enteredBy: o.enteredBy, imported: true,
    };
    plan.records.push({ seed: `${base}|${n}`, data, ...(newCategory ? { newCategory } : {}) });

    const mk = `${it.date.slice(0, 7)}\u0000${currency}`;
    const mb = months.get(mk) ?? { key: it.date.slice(0, 7), currency, count: 0, income: 0, expense: 0 };
    const tb = plan.totals[currency] ?? { income: 0, expense: 0, count: 0 };
    for (const b of [mb, tb]) {
      b.count++;
      if (it.amount > 0) b.income += it.amount;
      else b.expense += it.amount;
    }
    months.set(mk, mb);
    plan.totals[currency] = tb;
  }
  plan.months = [...months.values()].sort((a, b) => (a.key + a.currency < b.key + b.currency ? -1 : a.key + a.currency > b.key + b.currency ? 1 : 0));
  return plan;
}

type Table = 'tx' | 'category';
/**
 * Puts `data` under deterministicId(seed); a key already present counts as existing. The event log ignores a
 * put for a deleted key, so when the key is still absent afterwards the next variant (seed#1 … seed#5) is tried.
 */
async function putIdempotent(engine: ScreenEngine, spaceId: ID, type: Table, seed: string, data: (key: ID) => Record<string, unknown>): Promise<{ key: ID; existed: boolean }> {
  for (let i = 0; i <= MAX_TOMBSTONE_RETRIES; i++) {
    const key = await deterministicId(i === 0 ? seed : `${seed}#${i}`);
    const cur = engine.state(spaceId)[type][key] as { archived?: boolean } | undefined;
    if (cur?.archived) continue; // an archived category is not reused (nor un-archived): try the next variant
    if (cur) return { key, existed: true };
    await engine.record(spaceId, { op: 'put', type, key, data: data(key) });
    if (engine.state(spaceId)[type][key]) return { key, existed: false };
  }
  throw new Error('record could not be written');
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
function findCategory(st: SpaceState, name: string): Category | undefined {
  return Object.values(st.category).find((c) => !c.archived && sameName(c.name, name));
}

/**
 * Creates the needed categories (reusing an existing non-archived one of the same name), then records the rows.
 * Ids derive from the seeds, so re-running (or retrying after a failure) writes nothing twice. Stops at the first failure.
 */
export async function commitRowImport(engine: ScreenEngine, plan: RowPlan, o: { spaceId: ID; onProgress?: (done: number, total: number) => void }): Promise<CommitResult> {
  const res: CommitResult = { recorded: 0, existing: 0, total: plan.records.length, failed: false };
  const catIds = new Map<string, ID>();
  try {
    for (const r of plan.records) {
      if (!r.newCategory) continue;
      const lower = r.newCategory.toLowerCase();
      if (catIds.has(lower)) continue;
      const found = findCategory(engine.state(o.spaceId), r.newCategory);
      if (found) { catIds.set(lower, found.id); continue; }
      const { key } = await putIdempotent(engine, o.spaceId, 'category', `rowcat|${o.spaceId}|${lower}`, () => ({ name: r.newCategory!, ...NEW_CATEGORY_LOOK }));
      catIds.set(lower, key);
    }
  } catch {
    res.failed = true;
    return res;
  }
  let done = 0;
  for (const r of plan.records) {
    try {
      const categoryId = r.newCategory ? catIds.get(r.newCategory.toLowerCase()) : undefined;
      const data = categoryId ? { ...r.data, categoryId } : r.data;
      const { existed } = await putIdempotent(engine, o.spaceId, 'tx', r.seed, () => ({ ...data }));
      if (existed) res.existing++;
      else res.recorded++;
    } catch {
      res.failed = true;
      return res;
    }
    o.onProgress?.(++done, res.total);
  }
  return res;
}
