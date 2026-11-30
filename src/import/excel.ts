import { unzipSync, zipSync } from 'fflate';
import readXlsxFile from 'read-excel-file/browser';
import { parseAmount, type Minor } from '../core/money';
import { addDays, periodOf } from '../core/period';
import type { ID, SpaceState } from '../domain/types';
import type { ScreenEngine } from '../ui/ctx';

export type Cell = string | number | Date | null;
export interface Workbook { sheets: { name: string; rows: Cell[][] }[] }

/**
 * Unpacks the archive with fflate's synchronous unzipSync and hands the reader an uncompressed (stored) copy:
 * the reader's own asynchronous unzip starts blob: Web Workers for larger entries, which the app's
 * Content-Security-Policy (worker-src 'self') blocks. Stored entries are read without inflating.
 */
function storedCopy(bytes: Uint8Array): Uint8Array {
  const entries = unzipSync(bytes, { filter: (f) => f.name.endsWith('.xml') || f.name.endsWith('.rels') });
  return zipSync(entries, { level: 0 });
}

/** Reads every sheet from a local File/Blob (nothing is uploaded). Booleans become empty cells. */
export async function readWorkbook(file: Blob): Promise<Workbook> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let input: Uint8Array;
  try {
    input = storedCopy(bytes);
  } catch {
    input = bytes; // not a zip archive: the reader reports it as an invalid file
  }
  const sheets = await readXlsxFile(input);
  return {
    sheets: sheets.map((s) => ({
      name: s.sheet,
      rows: s.data.map((r) => r.map((c): Cell => (typeof c === 'boolean' || c === undefined ? null : c))),
    })),
  };
}

/** Row and column numbers below are 0-based indices into `rows`. */
export interface ImportMapping {
  sheet: string;
  targetSpaceId: ID;
  headerRow: number;
  firstCol: number;
  lastCol: number;
  headerMeans: 'periodStart' | 'periodEnd';
  startDay: number;
  block?: { fromRow: number; toRow: number };
  rows?: { row: number; as: 'income' | 'transferIn' | 'transferOut' | 'expense'; counterpartSpaceId?: ID; categoryId?: ID; label: string; enteredBy?: ID }[];
}

export interface AmountRule {
  amount: Minor;
  tolerance: Minor;
  fromPeriod?: string;
  toPeriod?: string;
  action: 'category' | 'transferOut' | 'transferIn' | 'skip' | 'debtPayment';
  categoryId?: ID;
  counterpartSpaceId?: ID;
  debtId?: ID;
}

export interface PlannedItem {
  kind: 'tx' | 'transferLeg' | 'skip';
  /** space the record is written to */
  spaceId: ID;
  /** `data` lacks the currency (taken from the space at commit time) and the ids (derived from `seed`) */
  data: Record<string, unknown>;
  /** stable per (sheet, cell, target space, role): the record id and re-commit idempotency derive from it */
  seed: string;
  /** transferLeg only */
  transferSeed?: string;
  /** the item that stands for the cell in the period totals (the second leg of a transfer is not) */
  primary: boolean;
  /** true when it comes from a summary row (not part of the block comparison) */
  summary: boolean;
  ruleIndex?: number;
  cell: string;
  amount: Minor;
}

export interface PeriodPlan {
  periodKey: string;
  /** period start, the date of every item */
  date: string;
  items: PlannedItem[];
  /** block items that are recorded as tx / transfer legs, once per cell */
  total: Minor;
  /** block cells excluded by skip rules */
  skipped: Minor;
  /** sum of the valid block cells, computed straight from the sheet (= total + skipped) */
  sheetTotal: Minor;
  /** summary-row amounts recorded */
  summaryTotal: Minor;
  /** non-empty block cells that were not usable amounts */
  ignored: number;
}

export function colLetters(c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const cellName = (row: number, col: number) => `${colLetters(col)}${row + 1}`;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const isoLocal = (d: Date) => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A header cell as 'YYYY-MM-DD': a Date (local calendar day) or such a string; otherwise null. */
export function headerDate(c: Cell | undefined): string | null {
  if (c instanceof Date) {
    if (Number.isNaN(c.getTime())) return null;
    // date-only values can land a hair off midnight (serial rounding, DST): within 2 h of it, read the day at noon
    const h = c.getHours();
    return isoLocal(h < 2 || h >= 22 ? new Date(c.getTime() + 12 * 3600000) : c);
  }
  if (typeof c === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.trim())) {
    const s = c.trim();
    const d = new Date(s + 'T00:00:00Z');
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
  }
  return null;
}

/** Minor units of a usable (positive) amount cell, or null. */
export function cellMinor(c: Cell | undefined): Minor | null {
  let v: number | null = null;
  if (typeof c === 'number') v = Number.isFinite(c) ? Math.round(c * 100) : null;
  else if (typeof c === 'string') v = parseAmount(c);
  return v !== null && v > 0 ? v : null;
}
const nonEmpty = (c: Cell | undefined) => c !== null && c !== undefined && !(typeof c === 'string' && c.trim() === '');

export interface Column { col: number; periodKey: string; date: string }

/** Period columns of the header row. */
export function periodColumns(wb: Workbook, m: ImportMapping): Column[] {
  const sheet = wb.sheets.find((s) => s.name === m.sheet);
  const hdr = sheet?.rows[m.headerRow] ?? [];
  const out: Column[] = [];
  for (let col = m.firstCol; col <= m.lastCol; col++) {
    const h = headerDate(hdr[col]);
    if (!h) continue;
    const p = periodOf(m.headerMeans === 'periodEnd' ? addDays(h, -1) : h, m.startDay);
    out.push({ col, periodKey: p.key, date: p.start });
  }
  return out;
}

const keyOk = (rule: AmountRule, key: string) => (!rule.fromPeriod || key >= rule.fromPeriod) && (!rule.toPeriod || key <= rule.toPeriod);

/** Index of the first rule matching an amount in a period, or -1. */
export function matchRule(rules: AmountRule[], amount: Minor, periodKey: string): number {
  return rules.findIndex((r) => Math.abs(amount - r.amount) <= r.tolerance && keyOk(r, periodKey));
}

/** Amounts that occur in at least `min` different periods of the block, most frequent first. */
export function frequentAmounts(wb: Workbook, m: ImportMapping, min = 3): { amount: Minor; periods: number }[] {
  const sheet = wb.sheets.find((s) => s.name === m.sheet);
  if (!sheet || !m.block) return [];
  const seen = new Map<Minor, Set<string>>();
  for (const { col, periodKey } of periodColumns(wb, m)) {
    for (let r = m.block.fromRow; r <= m.block.toRow; r++) {
      const v = cellMinor(sheet.rows[r]?.[col]);
      if (v === null) continue;
      if (!seen.has(v)) seen.set(v, new Set());
      seen.get(v)!.add(periodKey);
    }
  }
  return [...seen].map(([amount, s]) => ({ amount, periods: s.size })).filter((x) => x.periods >= min).sort((a, b) => b.periods - a.periods || b.amount - a.amount);
}

type Dir = 'out' | 'in';

/** `currencyOf` lets the planner avoid two-leg transfers between spaces whose base currencies differ. */
export function planImport(wb: Workbook, m: ImportMapping, rules: AmountRule[], enteredBy: ID, currencyOf?: (spaceId: ID) => string | undefined): PeriodPlan[] {
  const sheet = wb.sheets.find((s) => s.name === m.sheet);
  if (!sheet) return [];
  const plans = new Map<string, PeriodPlan>();
  const seedOf = (cell: string, role: string) => `${m.sheet}\u0000${cell}\u0000${m.targetSpaceId}\u0000${role}`;
  const summaryRows = new Set((m.rows ?? []).map((r) => r.row));
  const mismatch = (other: ID) => {
    const a = currencyOf?.(m.targetSpaceId);
    const b = currencyOf?.(other);
    return !!a && !!b && a !== b;
  };
  const base = (date: string, who: ID) => ({ date, enteredBy: who, imported: true });

  for (const { col, periodKey, date } of periodColumns(wb, m)) {
    const plan = plans.get(periodKey) ?? { periodKey, date, items: [], total: 0, skipped: 0, sheetTotal: 0, summaryTotal: 0, ignored: 0 };
    plans.set(periodKey, plan);

    const tx = (kind: 'expense' | 'income', amount: Minor, cell: string, extra: Record<string, unknown>, summary: boolean, who: ID, ruleIndex?: number): PlannedItem => ({
      kind: 'tx', spaceId: m.targetSpaceId, seed: seedOf(cell, 'tx'), summary, primary: true, cell, amount, ruleIndex,
      data: { kind, amount, ...base(date, who), ...extra },
    });
    /** Like `legs`, but a counterpart with another currency gets only the target leg, as income/expense. */
    const xfer = (dir: Dir, amount: Minor, cell: string, counterpart: ID, note: string | undefined, summary: boolean, who: ID, ruleIndex?: number): PlannedItem[] =>
      mismatch(counterpart)
        ? [tx(dir === 'out' ? 'expense' : 'income', amount, cell, { note: note ?? `${m.sheet}!${cell}` }, summary, who, ruleIndex)]
        : legs(dir, amount, cell, counterpart, note, summary, who, ruleIndex);
    /** Transfer between the target space and a counterpart: the leg in the target space stands for the cell. */
    const legs = (dir: Dir, amount: Minor, cell: string, counterpart: ID, note: string | undefined, summary: boolean, who: ID, ruleIndex?: number): PlannedItem[] => {
      const transferSeed = seedOf(cell, 'transfer');
      const mk = (d: Dir, spaceId: ID, other: ID, primary: boolean): PlannedItem => ({
        kind: 'transferLeg', spaceId, seed: seedOf(cell, 'leg-' + d), transferSeed, summary, primary, cell, amount, ruleIndex,
        data: { direction: d, counterpartSpaceId: other, amount, ...(note ? { note } : {}), ...base(date, who) },
      });
      const opposite: Dir = dir === 'out' ? 'in' : 'out';
      return [mk(dir, m.targetSpaceId, counterpart, true), mk(opposite, counterpart, m.targetSpaceId, false)];
    };

    if (m.block) {
      for (let r = m.block.fromRow; r <= m.block.toRow; r++) if (!summaryRows.has(r)) plan.sheetTotal += cellMinor(sheet.rows[r]?.[col]) ?? 0; // independent of the items
      for (let r = m.block.fromRow; r <= m.block.toRow; r++) {
        if (summaryRows.has(r)) continue; // configured as a summary row: handled below
        const raw = sheet.rows[r]?.[col];
        const cell = cellName(r, col);
        const amount = cellMinor(raw);
        if (amount === null) {
          if (nonEmpty(raw)) plan.ignored++;
          continue;
        }
        const ri = matchRule(rules, amount, periodKey);
        const rule = ri >= 0 ? rules[ri] : undefined;
        let items: PlannedItem[];
        if (rule?.action === 'skip') {
          plan.skipped += amount;
          plan.items.push({ kind: 'skip', spaceId: m.targetSpaceId, seed: seedOf(cell, 'skip'), data: {}, primary: true, summary: false, ruleIndex: ri, cell, amount });
          continue;
        } else if (rule?.action === 'transferOut' && rule.counterpartSpaceId) {
          items = xfer('out', amount, cell, rule.counterpartSpaceId, undefined, false, enteredBy, ri);
        } else if (rule?.action === 'transferIn' && rule.counterpartSpaceId) {
          items = xfer('in', amount, cell, rule.counterpartSpaceId, undefined, false, enteredBy, ri);
        } else if (rule?.action === 'transferIn') {
          items = [tx('income', amount, cell, {}, false, enteredBy, ri)];
        } else if (rule?.action === 'debtPayment' && rule.debtId) {
          items = [tx('expense', amount, cell, { debtId: rule.debtId, ...(rule.categoryId ? { categoryId: rule.categoryId } : {}) }, false, enteredBy, ri)];
        } else {
          items = [tx('expense', amount, cell, rule?.categoryId ? { categoryId: rule.categoryId } : {}, false, enteredBy, ri)];
        }
        plan.total += amount;
        plan.items.push(...items);
      }
    }

    for (const row of m.rows ?? []) {
      const amount = cellMinor(sheet.rows[row.row]?.[col]);
      if (amount === null) continue;
      const cell = cellName(row.row, col);
      const who = row.enteredBy ?? enteredBy;
      const note = row.label.trim() || undefined;
      // an income carries no category
      const extraFor = (kind: 'income' | 'expense') => ({ ...(note ? { note } : {}), ...(kind === 'expense' && row.categoryId ? { categoryId: row.categoryId } : {}) });
      let items: PlannedItem[];
      if (row.as === 'income' || row.as === 'expense') items = [tx(row.as, amount, cell, extraFor(row.as), true, who)];
      else if (!row.counterpartSpaceId) { const k = row.as === 'transferIn' ? 'income' : 'expense'; items = [tx(k, amount, cell, extraFor(k), true, who)]; }
      else items = xfer(row.as === 'transferIn' ? 'in' : 'out', amount, cell, row.counterpartSpaceId, note, true, who);
      plan.summaryTotal += amount;
      plan.items.push(...items);
    }
  }
  return [...plans.values()].sort((a, b) => (a.periodKey < b.periodKey ? -1 : a.periodKey > b.periodKey ? 1 : 0));
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** Deterministic 26-char id (Crockford base32 of the first 130 bits of SHA-256). */
export async function deterministicId(seed: string): Promise<ID> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)));
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const b of h) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
    if (out.length >= 26) break;
  }
  return out;
}

export interface CommitResult { recorded: number; existing: number; total: number; failed: boolean }
export interface CommitOptions {
  /** false for a space whose key the user does not hold: that leg is not written */
  canWrite?: (spaceId: ID) => boolean;
  onProgress?: (done: number, total: number) => void;
}

const currencyOf = (s: SpaceState): string => s.meta?.baseCurrency ?? s.meta?.currencies[0] ?? '';

/**
 * Records the planned items. Ids are derived from the cells, so records already present are skipped and a
 * repeated commit (or a retry after a partial failure) writes nothing twice. Stops at the first failure.
 */
export async function commitImport(engine: ScreenEngine, plan: PeriodPlan[], o: CommitOptions = {}): Promise<CommitResult> {
  const canWrite = o.canWrite ?? (() => true);
  const items = plan.flatMap((p) => p.items).filter((i) => i.kind !== 'skip' && canWrite(i.spaceId));
  const res: CommitResult = { recorded: 0, existing: 0, total: items.length, failed: false };
  let done = 0;
  for (const it of items) {
    try {
      const key = await deterministicId(it.seed);
      const st = engine.state(it.spaceId);
      const table = it.kind === 'tx' ? st.tx : st.transfer;
      if (table[key]) {
        res.existing++;
      } else {
        const currency = currencyOf(st);
        const data = it.kind === 'tx' ? { ...it.data, currency } : { ...it.data, currency, transferId: await deterministicId(it.transferSeed!) };
        await engine.record(it.spaceId, { op: 'put', type: it.kind === 'tx' ? 'tx' : 'transfer', key, data });
        res.recorded++;
      }
    } catch {
      res.failed = true;
      return res;
    }
    o.onProgress?.(++done, items.length);
  }
  return res;
}
