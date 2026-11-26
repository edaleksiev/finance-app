import writeExcelFile from 'write-excel-file/universal';
import { getLang, setLang, t, type Lang } from '../i18n';
import type { Period } from '../core/period';
import { periodTotals } from '../domain/balances';
import type { ID, SpaceState } from '../domain/types';

type Cell = string | number | null;
const major = (v: number): number => v / 100; // minor units are cents

/** Builds the sheets with all texts in `lang` (the UI language is restored right away; no await inside). */
function buildSheets(state: SpaceState, periods: Period[], lang: Lang) {
  const prev = getLang();
  setLang(lang);
  try {
    const name = (id: ID) => state.meta?.members.find((m) => m.userId === id)?.displayName ?? id;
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

    const rows: { date: string; row: Cell[] }[] = [];
    for (const x of Object.values(state.tx)) {
      rows.push({
        date: x.date,
        row: [x.date, x.kind === 'income' ? t('tx.type.income') : t('tx.type.expense'), catName(x.categoryId), x.note ?? '', major(x.kind === 'income' ? x.amount : -x.amount), x.currency, name(x.enteredBy)],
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
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const header = ['xl.date', 'xl.type', 'xl.category', 'xl.note', 'xl.amount', 'xl.currency', 'xl.enteredBy'] as const;
    const transactions: Cell[][] = [header.map((k) => t(k)), ...rows.map((r) => r.row)];
    return { summary, transactions, names: ['Summary', 'Transactions'] };
  } finally {
    setLang(prev);
  }
}

const toSheetData = (rows: Cell[][]) =>
  rows.map((r, i) =>
    r.map((v) => {
      if (v === null || v === '') return null;
      if (typeof v === 'number') return { value: v, type: Number as NumberConstructor, format: '0.00' };
      return i === 0 ? { value: v, type: String as StringConstructor, fontWeight: 'bold' as const } : { value: v, type: String as StringConstructor };
    }),
  );

/** Sheet 1: expense totals per category (rows) and period (columns); sheet 2: all transactions. */
export async function exportExcel(state: SpaceState, periods: Period[], lang: Lang): Promise<Blob> {
  const { summary, transactions, names } = buildSheets(state, periods, lang);
  return writeExcelFile([
    { data: toSheetData(summary), sheet: names[0] },
    { data: toSheetData(transactions), sheet: names[1] },
  ]).toBlob();
}
