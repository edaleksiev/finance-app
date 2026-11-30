import { writeXlsx, XLSX_MIME } from './xlsx';
import { getLang, setLang, t, type Lang } from '../i18n';
import type { Period } from '../core/period';
import { periodTotals } from '../domain/balances';
import { emptyState } from '../domain/events';
import type { ID, SpaceState } from '../domain/types';

type Cell = string | number | null;
const major = (v: number): number => v / 100; // minor units are cents

/** Builds the sheets with all texts in `lang` (the UI language is restored right away; no await inside). */
function buildSheets(state: SpaceState, periods: Period[], lang: Lang, range?: { from: string; to: string }) {
  const prev = getLang();
  setLang(lang);
  try {
    // an author who is not (or no longer) a member: a generic label, never the raw user id
    const name = (id: ID) => state.meta?.members.find((m) => m.userId === id)?.displayName ?? t('rep.member.others');
    const catName = (id?: ID) => (id && state.category[id]?.name) || t('tx.uncategorized');

    const currencies = [...new Set([...(state.meta?.currencies ?? []), ...Object.values(state.tx).map((x) => x.currency)])];
    const summary: Cell[][] = [[t('xl.category'), t('xl.currency'), ...periods.map((p) => p.key)]];
    for (const cur of currencies) {
      const totals = periods.map((p) => periodTotals(state, p, cur).byCategory);
      const cats = [...new Set(totals.flatMap((b) => Object.keys(b)))];
      cats.sort((a, b) => catName(a === 'uncategorized' ? undefined : a).localeCompare(catName(b === 'uncategorized' ? undefined : b)));
      for (const c of cats) {
        summary.push([catName(c === 'uncategorized' ? undefined : c), cur, ...totals.map((b) => major(b[c] ?? 0))]);
      }
    }

    let rows: { date: string; row: Cell[] }[] = [];
    for (const x of Object.values(state.tx)) {
      rows.push({
        date: x.date,
        row: [x.date, x.kind === 'income' ? t('tx.type.income') : t('tx.type.expense'), x.kind === 'income' && !x.categoryId ? t('tx.type.income') : catName(x.categoryId), x.note ?? '', major(x.kind === 'income' ? x.amount : -x.amount), x.currency, name(x.enteredBy)],
      });
    }
    for (const x of Object.values(state.transfer)) {
      rows.push({
        date: x.date,
        row: [x.date, x.direction === 'in' ? t('tx.transferIn') : t('tx.transferOut'), '', x.note ?? '', major(x.direction === 'in' ? x.amount : -x.amount), x.currency, name(x.enteredBy)],
      });
    }
    for (const x of Object.values(state.exchange)) {
      rows.push({ date: x.date, row: [x.date, t('tx.type.exchange'), '', x.note ?? '', major(-x.fromAmount), x.fromCurrency, name(x.enteredBy)] });
      rows.push({ date: x.date, row: [x.date, t('tx.type.exchange'), '', x.note ?? '', major(x.toAmount), x.toCurrency, name(x.enteredBy)] });
    }
    if (range) rows = rows.filter((r) => r.date >= range.from && r.date <= range.to);
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const header = ['xl.date', 'xl.type', 'xl.category', 'xl.note', 'xl.amount', 'xl.currency', 'xl.enteredBy'] as const;
    const transactions: Cell[][] = [header.map((k) => t(k)), ...rows.map((r) => r.row)];
    return { summary, transactions, names: [t('xl.summary'), t('xl.transactions')] };
  } finally {
    setLang(prev);
  }
}

/** Sheet 1: expense totals per category (rows) and period (columns); sheet 2: all transactions. */
export async function exportExcel(state: SpaceState, periods: Period[], lang: Lang): Promise<Blob> {
  const { summary, transactions, names } = buildSheets(state, periods, lang);
  const bytes = writeXlsx([
    { name: names[0], rows: summary },
    { name: names[1], rows: transactions },
  ]);
  return new Blob([bytes as BlobPart], { type: XLSX_MIME });
}

/**
 * Report export over several spaces for [from, to]: the same two sheets, with the summary per period of
 * `periods` and only the transactions of the range. With more than one space each row starts with the space.
 */
export async function exportExcelSpaces(spaces: { name: string; state: SpaceState }[], periods: Period[], range: { from: string; to: string }, lang: Lang): Promise<Blob> {
  const multi = spaces.length > 1;
  let summary: Cell[][] = [];
  let transactions: Cell[][] = [];
  let names: string[] = [];
  for (const sp of spaces) {
    const b = buildSheets(sp.state, periods, lang, range);
    names = b.names;
    const tag = (rows: Cell[][]) => (multi ? rows.map((r) => [sp.name, ...r]) : rows);
    if (summary.length === 0) summary = multi ? [[spaceHeader(lang), ...b.summary[0]]] : [b.summary[0]];
    if (transactions.length === 0) transactions = multi ? [[spaceHeader(lang), ...b.transactions[0]]] : [b.transactions[0]];
    summary.push(...tag(b.summary.slice(1)));
    transactions.push(...tag(b.transactions.slice(1)));
  }
  if (names.length === 0) {
    const b = buildSheets(emptyState(), periods, lang, range);
    ({ summary, transactions, names } = b);
  }
  const bytes = writeXlsx([
    { name: names[0], rows: summary },
    { name: names[1], rows: transactions },
  ]);
  return new Blob([bytes as BlobPart], { type: XLSX_MIME });
}

function spaceHeader(lang: Lang): string {
  const prev = getLang();
  setLang(lang);
  try {
    return t('xl.space');
  } finally {
    setLang(prev);
  }
}
