import { beforeEach, describe, expect, it } from 'vitest';
import { exportRows, rowsFileName, type ListRow } from '../../src/export/rows';
import { readWorkbook } from '../../src/import/excel';
import { setLang } from '../../src/i18n';

const names = { space: (r: ListRow) => (r.spaceId === 'a' ? 'Space A' : 'Space B'), category: (r: ListRow) => (r.kind === 'expense' ? 'Food' : r.kind === 'income' ? 'Income' : ''), member: () => 'User A' };
const rows: ListRow[] = [
  { kind: 'expense', spaceId: 'a', date: '2025-03-02', amount: 1250, currency: 'USD', note: 'lunch' },
  { kind: 'income', spaceId: 'a', date: '2025-03-01', amount: 5000, currency: 'USD' },
  { kind: 'transfer', spaceId: 'b', date: '2025-03-01', amount: 300, currency: 'EUR', direction: 'out' },
  { kind: 'exchange', spaceId: 'a', date: '2025-02-28', amount: 10000, currency: 'USD', toAmount: 9000, toCurrency: 'EUR' },
];

beforeEach(() => setLang('en'));

describe('exportRows', () => {
  it('lists exactly the given rows with signed amounts, an exchange as two currency rows, and per-currency totals', async () => {
    const wb = await readWorkbook(exportRows(rows, names));
    const s = wb.sheets[0].rows;
    expect(s[0]).toEqual(['Date', 'Type', 'Space', 'Category', 'Note', 'Amount', 'Currency', 'Entered by']);
    expect(s.slice(1, 6)).toEqual([
      ['2025-03-02', 'Expense', 'Space A', 'Food', 'lunch', -12.5, 'USD', 'User A'],
      ['2025-03-01', 'Income', 'Space A', 'Income', null, 50, 'USD', 'User A'],
      ['2025-03-01', 'Transfer out', 'Space B', null, null, -3, 'EUR', 'User A'],
      ['2025-02-28', 'Exchange', 'Space A', null, null, -100, 'USD', 'User A'],
      ['2025-02-28', 'Exchange', 'Space A', null, null, 90, 'EUR', 'User A'],
    ]);
    const trim = (r: unknown[]) => { const x = [...r]; while (x.length && x[x.length - 1] === null) x.pop(); return x; };
    const tail = s.slice(6).filter((r) => r.some((c) => c !== null)).map(trim);
    // its own block from column A: a title, its own header row, one row per currency (never one total across currencies)
    expect(tail[0]).toEqual(['Totals per currency']);
    expect(tail[1]).toEqual(['Currency', 'Income', 'Expenses', 'Net']);
    expect(tail.slice(2)).toEqual([['USD', 50, -12.5, 37.5]]); // transfers and exchanges are not income or expense
  });
  it('an empty list gives only the header', async () => {
    const wb = await readWorkbook(exportRows([], names));
    expect(wb.sheets[0].rows.length).toBe(1);
  });
  it('names the file by range, open ends as all', () => {
    expect(rowsFileName('2025-01-01', '2025-12-31')).toBe('transactions_2025-01-01_2025-12-31.xlsx');
    expect(rowsFileName('', '')).toBe('transactions_all_all.xlsx');
  });
});
