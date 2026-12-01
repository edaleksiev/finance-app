import { writeXlsx, XLSX_MIME, type XCell, type XSheet } from './xlsx';
import { t } from '../i18n';

/** A listed Transactions row, as far as the export needs it. */
export interface ListRow {
  kind: 'expense' | 'income' | 'transfer' | 'exchange';
  spaceId: string;
  date: string;
  /** Minor units (an exchange: the amount paid, in `currency`). */
  amount: number;
  currency: string;
  /** Exchange only: the amount received. */
  toAmount?: number;
  toCurrency?: string;
  note?: string;
  direction?: 'out' | 'in';
}

/** How the list shows names; the export uses the same texts. */
export interface RowNames<R extends ListRow> {
  space: (r: R) => string;
  category: (r: R) => string;
  member: (r: R) => string;
}

const major = (v: number): number => v / 100;

/**
 * The sheet of exactly the given rows (in the given order): date (ISO), type, space, category, note, signed
 * amount (expenses and outgoing money negative), currency, entered by. An exchange gives two rows, one per
 * currency. Below, a separate block from column A: per-currency income / expense / net (never one total across currencies).
 */
export function rowsSheet<R extends ListRow>(rows: R[], names: RowNames<R>): XSheet {
  const out: XCell[][] = [(['xl.date', 'xl.type', 'xl.space', 'xl.category', 'xl.note', 'xl.amount', 'xl.currency', 'xl.enteredBy'] as const).map((k) => t(k))];
  const income: Record<string, number> = {};
  const expense: Record<string, number> = {};
  for (const r of rows) {
    const head = (type: string): XCell[] => [r.date, type, names.space(r), names.category(r), r.note ?? ''];
    const by = names.member(r);
    if (r.kind === 'exchange') {
      out.push([...head(t('tx.type.exchange')), major(-r.amount), r.currency, by]);
      out.push([...head(t('tx.type.exchange')), major(r.toAmount ?? 0), r.toCurrency ?? '', by]);
    } else if (r.kind === 'transfer') {
      const inn = r.direction === 'in';
      out.push([...head(inn ? t('tx.transferIn') : t('tx.transferOut')), major(inn ? r.amount : -r.amount), r.currency, by]);
    } else {
      const isIncome = r.kind === 'income';
      out.push([...head(isIncome ? t('tx.type.income') : t('tx.type.expense')), major(isIncome ? r.amount : -r.amount), r.currency, by]);
      const tot = isIncome ? income : expense;
      tot[r.currency] = (tot[r.currency] ?? 0) + r.amount;
    }
  }
  const currencies = [...new Set([...Object.keys(income), ...Object.keys(expense)])].sort();
  if (currencies.length > 0) {
    out.push([]);
    // its own block from column A, with its own header row (the list's columns do not fit it)
    out.push([t('xl.totalsPerCurrency')]);
    out.push([t('xl.currency'), t('xl.income'), t('xl.expense'), t('xl.net')]);
    for (const c of currencies) out.push([c, major(income[c] ?? 0), major(-(expense[c] ?? 0)), major((income[c] ?? 0) - (expense[c] ?? 0))]);
  }
  return { name: t('xl.transactions'), rows: out };
}

export function exportRows<R extends ListRow>(rows: R[], names: RowNames<R>): Blob {
  return new Blob([writeXlsx([rowsSheet(rows, names)]) as BlobPart], { type: XLSX_MIME });
}

/** `transactions_<from>_<to>.xlsx`; an open end reads `all`. */
export const rowsFileName = (from: string, to: string): string => `transactions_${from || 'all'}_${to || 'all'}.xlsx`;
