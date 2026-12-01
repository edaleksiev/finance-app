// Date cells must not depend on the device's time zone; also run with TZ=America/New_York and TZ=Europe/Istanbul.
// forced (not `??=`): a CI with TZ=UTC must still exercise the shift
process.env.TZ = 'Europe/Istanbul';
import { describe, expect, it } from 'vitest';
import type { Cell } from '../../src/import/excel';
import { deterministicId } from '../../src/import/excel';
import {
  commitRowImport, detectRowColumns, rowAmount, rowAmountCurrency, rowDate, fileCategories, parseRowSheet, planRowImport,
  type CategoryChoice, type ParsedRow, type RowColumns,
} from '../../src/import/rows';
import { fakeEngine, metaEv, put } from '../ui/fake';

const SP = 'space-1';
/** what the reader returns for a date cell: the sheet's wall-clock value as a UTC instant */
const d = (y: number, m: number, day: number, h = 0, min = 0) => new Date(Date.UTC(y, m - 1, day, h, min));
const meta = (currencies = ['EUR', 'USD']) => metaEv({ id: SP, name: 'S1', currencies, baseCurrency: currencies[0], periodStartDay: 1, members: [] });

const EN: Cell[][] = [
  ['Account statement', null, null, null, null],
  [null, null, null, null, null],
  ['Date', 'Description', 'Amount (EUR)', 'Currency', 'Category'],
  [d(2024, 1, 19), 'Corner shop', -4.2, 'EUR', 'Food'],
  ['2024-01-20', 'Bakery', '-8,05', 'eur', 'Food'],
  ['21.01.2024', 'Salary', '1.234,56', 'EUR', 'Work'],
  ['22/01/2024', 'Book store', '-1,234.50', 'EUR', 'Hobby'],
  ['Total', null, -1000, null, null],
  ['continued on next page', null, null, null, null],
  ['2024-02-01', 'Nothing', 0, 'EUR', ''],
  ['2024-02-02', 'Abroad', -10, 'GBP', ''],
  ['2024-02-03', 'Kiosk', -3, null, ''],
  [null, null, null, null, null],
];

const opts = (choices: Record<string, CategoryChoice> = {}) => ({ spaceId: SP, currencies: ['EUR', 'USD'], baseCurrency: 'EUR', choices, enteredBy: 'u1' });

const row = (date: string, amount: number, note = 'Corner shop', category = 'Food', currency: string | null = 'EUR', r = 0): ParsedRow => ({ row: r, date, amount, currency, note, category });

describe('detectRowColumns', () => {
  it('prefers the booking date over the value date', () => {
    expect(detectRowColumns([['Valutadatum', 'Buchungstag', 'Betrag'], ['2024-01-20', '2024-01-19', -4.2]])).toMatchObject({ date: 1, amount: 2 });
    expect(detectRowColumns([['Value date', 'Date', 'Amount'], ['2024-01-20', '2024-01-19', -4.2]])).toMatchObject({ date: 1, amount: 2 });
    expect(detectRowColumns([['Valuta', 'Betrag'], ['2024-01-20', -4.2]])).toMatchObject({ date: 0, amount: 1 });
  });

  it('German compound headers match as a word suffix (invented generic bank layout)', () => {
    const rows: Cell[][] = [['Buchungstag', 'Wertstellung', 'Buchungstext', 'Betrag', 'Währung'], ['2024-01-19', '2024-01-20', 'Bakery', -4.2, 'EUR']];
    expect(detectRowColumns(rows)).toEqual({ headerRow: 0, date: 0, amount: 3, note: 2, currency: 4, category: null });
    const rows2: Cell[][] = [['Buchungsdatum', 'Zahlungsbetrag', 'Verwendungszweck'], ['2024-01-19', -4.2, 'Bakery']];
    expect(detectRowColumns(rows2)).toEqual({ headerRow: 0, date: 0, amount: 1, note: 2, currency: null, category: null });
    // English words keep the word-start rule
    expect(detectRowColumns([['Update', 'Context'], ['2024-01-19', -4.2]])).toBeNull();
  });

  it('finds the English header below a title', () => {
    expect(detectRowColumns(EN)).toEqual({ headerRow: 2, date: 0, amount: 2, note: 1, currency: 3, category: 4 });
  });
  it('Turkish header', () => {
    expect(detectRowColumns([['TARİH', 'AÇIKLAMA', 'Tutar', 'Para Birimi', 'Kategori'], ['19.01.2024', 'Bakery', '-4,20', 'TRY', '']])).toEqual({ headerRow: 0, date: 0, amount: 2, note: 1, currency: 3, category: 4 });
  });
  it('German header, optional columns missing', () => {
    expect(detectRowColumns([['x'], ['Buchungstag', 'Valuta', 'Verwendungszweck', 'Betrag', 'Währung'], [d(2024, 1, 19), d(2024, 1, 19), 'Bakery', -4.2, 'EUR']])).toEqual({ headerRow: 1, date: 0, amount: 3, note: 2, currency: 4, category: null });
  });
  it('null without date and amount headers, or beyond the first 20 rows', () => {
    expect(detectRowColumns([['Name', 'Value']])).toBeNull();
    const late: Cell[][] = Array.from({ length: 20 }, () => ['x']);
    late.push(['Date', 'Amount'], ['2024-01-01', 5]);
    expect(detectRowColumns(late)).toBeNull();
  });
  it('matches whole words only and needs a data row below', () => {
    expect(detectRowColumns([['Last update', 'Amount'], ['2024-01-01', 5]])).toBeNull();
    expect(detectRowColumns([['Date', 'Amount'], ['no data', 'here']])).toBeNull();
    expect(detectRowColumns([['Date', 'Amount'], [null, null], ['Opening balance', null], ['2024-01-01', '-4,20']])).toMatchObject({ headerRow: 0 });
  });
  it('skips a title row above the real header', () => {
    const rows: Cell[][] = [
      ['Statement date', 'Opening amount', null],
      ['Date', 'Description', 'Amount'],
      ['2024-01-02', 'Bakery', '-4,20'],
    ];
    expect(detectRowColumns(rows)).toEqual({ headerRow: 1, date: 0, amount: 2, note: 1, currency: null, category: null });
  });
});

describe('rowAmountCurrency and two-digit years', () => {
  it('returns the currency written next to the number as an ISO code', () => {
    const cases: [string, string | null][] = [['€ 5', 'EUR'], ['$ 5', 'USD'], ['£5', 'GBP'], ['-8,05 ₺', 'TRY'], ['8,05 TL', 'TRY'], ['chf 1.234,56', 'CHF'], ['5', null]];
    for (const [i, cur] of cases) expect([i, rowAmountCurrency(i)?.currency]).toEqual([i, cur]);
    expect(rowAmountCurrency('-€8,05')).toEqual({ amount: -805, currency: 'EUR' });
    expect(rowAmountCurrency(12)).toEqual({ amount: 1200, currency: null });
  });
  it('uses the amount currency when there is no currency column; a column wins when both are present', () => {
    const rows: Cell[][] = [['Date', 'Amount', 'Currency'], ['2024-01-02', '$ 5', ''], ['2024-01-03', '€ 5', 'GBP'], ['2024-01-04', '7', '']];
    expect(parseRowSheet(rows, { headerRow: 0, date: 0, amount: 1, note: null, currency: null, category: null }).items.map((i) => i.currency)).toEqual(['USD', 'EUR', null]);
    expect(parseRowSheet(rows, { headerRow: 0, date: 0, amount: 1, note: null, currency: 2, category: null }).items.map((i) => i.currency)).toEqual(['USD', 'GBP', null]);
  });
  it('an amount currency the space does not hold is skipped and listed', () => {
    const items = [{ ...row('2024-01-02', 500, 'a', 'X'), currency: 'USD' }];
    const plan = planRowImport(items, { spaceId: 's', currencies: ['EUR'], baseCurrency: 'EUR', choices: {}, enteredBy: 'u' });
    expect(plan.records).toHaveLength(0);
    expect(plan.skippedCurrency).toHaveLength(1);
  });
  it('reads dd.mm.yy and dd/mm/yy as 20yy, rejects invalid ones', () => {
    expect(rowDate('05.03.24')).toBe('2024-03-05');
    expect(rowDate('5/3/24')).toBe('2024-03-05');
    expect(rowDate('31.02.24')).toBeNull();
    expect(rowDate('05.13.24')).toBeNull();
    expect(rowDate('05.03.2')).toBeNull();
    expect(rowDate('05.03.245')).toBeNull();
  });
});

describe('rowDate / rowAmount', () => {
  it('date cells use the UTC calendar day of the reader output, whatever the device time zone', () => {
    expect(rowDate(new Date(Date.UTC(2024, 0, 31, 22, 30)))).toBe('2024-01-31');
    expect(rowDate(new Date(Date.UTC(2024, 0, 31, 21, 30)))).toBe('2024-01-31');
    expect(rowDate(new Date(Date.UTC(2024, 0, 31)))).toBe('2024-01-31');
    expect(rowDate(new Date(Date.UTC(2024, 0, 31, 23, 59, 59, 900)))).toBe('2024-02-01'); // serial rounding to the next minute
    expect(rowDate(new Date(Date.UTC(2024, 0, 30, 23, 59, 59, 990)))).toBe('2024-01-31');
    expect(rowDate(new Date(NaN))).toBeNull();
  });
  it('day-first string dates', () => {
    expect(rowDate('03/04/2024')).toBe('2024-04-03');
    expect(rowDate('3.4.2024')).toBe('2024-04-03');
    expect(rowDate('2024-04-03 10:15')).toBe('2024-04-03');
  });
  it('signed amounts with currency symbols, codes, unicode minus, trailing minus and parentheses', () => {
    const cases: [string, number | null][] = [
      ['-€8,05', -805], ['−€8,05', -805], ['€−8,05', -805], ['(8,05)', -805], ['(€ 8,05)', -805], ['€ -8,05', -805], ['-8,05 €', -805],
      ['EUR -1.234,56', -123456], ['8,05-', -805], ['−8,05', -805], ['+12', 1200], ['1,234.50 USD', 123450], ['tl 5', 500],
      ['Total5', null], ['Ref 12', null], ['12 abc', null], ['--5', null], ['-(5)', null], ['(-5)', null], ['-5-', null], ['', null], ['€', null],
    ];
    for (const [input, want] of cases) expect([input, rowAmount(input)]).toEqual([input, want]);
  });
});

describe('parseRowSheet', () => {
  const cols = detectRowColumns(EN)!;
  const res = parseRowSheet(EN, cols);
  it('parses dates and signed amounts of every supported form', () => {
    expect(res.items.slice(0, 4).map((i) => [i.date, i.amount, i.currency, i.note, i.category])).toEqual([
      ['2024-01-19', -420, 'EUR', 'Corner shop', 'Food'],
      ['2024-01-20', -805, 'EUR', 'Bakery', 'Food'],
      ['2024-01-21', 123456, 'EUR', 'Salary', 'Work'],
      ['2024-01-22', -123450, 'EUR', 'Book store', 'Hobby'],
    ]);
    expect(res.items.map((i) => i.row)).toEqual([3, 4, 5, 6, 10, 11]);
    expect(res.items[5].currency).toBeNull();
  });
  it('skips totals, note lines and zero amounts with a reason; ignores blank rows', () => {
    expect(res.skipped).toEqual([{ row: 7, reason: 'noDate' }, { row: 8, reason: 'noDate' }, { row: 9, reason: 'zero' }]);
    const r2 = parseRowSheet([['Date', 'Amount'], ['2024-01-01', 'abc'], ['2024-13-01', 5], ['31.02.2024', 5]], { headerRow: 0, date: 0, amount: 1, note: null, currency: null, category: null });
    expect(r2.skipped).toEqual([{ row: 1, reason: 'noAmount' }, { row: 2, reason: 'noDate' }, { row: 3, reason: 'noDate' }]);
  });
  it('honours overridden columns', () => {
    const cols2: RowColumns = { ...cols, note: 4, category: null };
    const r = parseRowSheet(EN, cols2);
    expect(r.items[0]).toMatchObject({ note: 'Food', category: '' });
  });
});

describe('fileCategories', () => {
  it('counts and per-sign, per-currency totals, sorted by expense size then name', () => {
    const items = [row('2024-01-01', -100, 'a', 'B'), row('2024-01-02', -500, 'b', 'A'), row('2024-01-03', 300, 'c', 'B'), row('2024-01-04', 50, 'd', ''), row('2024-01-05', -100, 'e', 'C')];
    expect(fileCategories(items, 'EUR')).toEqual([
      { name: 'A', count: 1, byCurrency: [{ currency: 'EUR', count: 1, income: 0, expense: -500 }] },
      { name: 'B', count: 2, byCurrency: [{ currency: 'EUR', count: 2, income: 300, expense: -100 }] },
      { name: 'C', count: 1, byCurrency: [{ currency: 'EUR', count: 1, income: 0, expense: -100 }] },
      { name: '', count: 1, byCurrency: [{ currency: 'EUR', count: 1, income: 50, expense: 0 }] },
    ]);
  });
  it('never sums across currencies', () => {
    const items = [{ ...row('2024-01-01', -100, 'a', 'A'), currency: 'USD' }, { ...row('2024-01-02', -200, 'b', 'A'), currency: 'EUR' }, row('2024-01-03', 70, 'c', 'A')];
    expect(fileCategories(items, 'EUR')[0].byCurrency).toEqual([
      { currency: 'EUR', count: 2, income: 70, expense: -200 },
      { currency: 'USD', count: 1, income: 0, expense: -100 },
    ]);
  });
});

describe('planRowImport', () => {
  const items = parseRowSheet(EN, detectRowColumns(EN)!).items;

  it('maps signs to kinds, currencies, notes and categories', () => {
    const plan = planRowImport(items, opts({ Food: { kind: 'existing', id: 'cat-food' }, Work: { kind: 'new', name: 'Work' }, Hobby: { kind: 'new', name: 'Leisure' }, '': { kind: 'new', name: '' } }));
    expect(plan.skippedCurrency.map((i) => i.note)).toEqual(['Abroad']);
    expect(plan.records.map((r) => r.data)).toEqual([
      { kind: 'expense', date: '2024-01-19', amount: 420, currency: 'EUR', categoryId: 'cat-food', note: 'Corner shop', enteredBy: 'u1', imported: true },
      { kind: 'expense', date: '2024-01-20', amount: 805, currency: 'EUR', categoryId: 'cat-food', note: 'Bakery', enteredBy: 'u1', imported: true },
      { kind: 'income', date: '2024-01-21', amount: 123456, currency: 'EUR', note: 'Salary (Work)', enteredBy: 'u1', imported: true },
      { kind: 'expense', date: '2024-01-22', amount: 123450, currency: 'EUR', note: 'Book store', enteredBy: 'u1', imported: true },
      { kind: 'expense', date: '2024-02-03', amount: 300, currency: 'EUR', note: 'Kiosk', enteredBy: 'u1', imported: true },
    ]);
    expect(plan.records.map((r) => r.newCategory)).toEqual([undefined, undefined, undefined, 'Leisure', undefined]);
  });

  it('income mapping: no categoryId, no appended name; skip mapping drops rows', () => {
    const plan = planRowImport(items, opts({ Work: { kind: 'income' }, Food: { kind: 'skip' } }));
    expect(plan.records.find((r) => r.data.kind === 'income')!.data).toEqual({ kind: 'income', date: '2024-01-21', amount: 123456, currency: 'EUR', note: 'Salary', enteredBy: 'u1', imported: true });
    expect(plan.records.map((r) => r.data.note)).toEqual(['Salary', 'Book store', 'Kiosk']);
    expect(plan.records.every((r) => !('categoryId' in r.data && r.data.kind === 'income'))).toBe(true);
  });

  it('positive rows mapped to an existing category stay income without categoryId', () => {
    const plan = planRowImport([row('2024-03-01', 999, 'Refund', 'Food')], opts({ Food: { kind: 'existing', id: 'cat-food' } }));
    expect(plan.records[0].data).toEqual({ kind: 'income', date: '2024-03-01', amount: 999, currency: 'EUR', note: 'Refund (Food)', enteredBy: 'u1', imported: true });
    expect(plan.records[0].newCategory).toBeUndefined();
  });

  it('occurrence seeds keep same-day duplicates and are stable', () => {
    const dup = [row('2024-01-05', -420, 'Bakery'), row('2024-01-05', -420, 'Bakery'), row('2024-01-05', -420, 'Corner shop')];
    const a = planRowImport(dup, opts()).records.map((r) => r.seed);
    expect(a).toEqual([
      `row|${SP}|2024-01-05|-420|EUR|Bakery|1`,
      `row|${SP}|2024-01-05|-420|EUR|Bakery|2`,
      `row|${SP}|2024-01-05|-420|EUR|Corner shop|1`,
    ]);
    expect(planRowImport(dup, opts()).records.map((r) => r.seed)).toEqual(a);
    // a null currency resolves to the base currency in the seed
    expect(planRowImport([row('2024-01-05', -420, 'Bakery', '', null)], opts()).records[0].seed).toBe(`row|${SP}|2024-01-05|-420|EUR|Bakery|1`);
  });

  it('month buckets and per-currency totals', () => {
    const plan = planRowImport(
      [row('2024-01-05', -500), row('2024-01-20', 2000, 'Pay', ''), row('2024-02-01', -300), row('2024-02-02', -100, 'x', 'Food', 'USD')],
      opts(),
    );
    expect(plan.months).toEqual([
      { key: '2024-01', currency: 'EUR', count: 2, income: 2000, expense: -500 },
      { key: '2024-02', currency: 'EUR', count: 1, income: 0, expense: -300 },
      { key: '2024-02', currency: 'USD', count: 1, income: 0, expense: -100 },
    ]);
    expect(plan.totals).toEqual({ EUR: { income: 2000, expense: -800, count: 3 }, USD: { income: 0, expense: -100, count: 1 } });
  });
});

describe('commitRowImport', () => {
  const items = [row('2024-01-05', -420, 'Bakery', 'Food'), row('2024-01-05', -420, 'Bakery', 'Food'), row('2024-01-06', -100, 'Kiosk', 'Snacks'), row('2024-01-07', 900, 'Pay', 'Work')];
  const choices: Record<string, CategoryChoice> = { Food: { kind: 'new', name: 'Food' }, Snacks: { kind: 'new', name: 'Snacks' }, Work: { kind: 'income' } };

  it('creates categories once, records everything, second run is all existing', async () => {
    const { engine } = fakeEngine({ [SP]: [meta(), put('category', 'cat-old', { name: ' snacks ', icon: 'x', color: '#000' })] });
    const plan = planRowImport(items, opts(choices));
    const progress: number[] = [];
    const r1 = await commitRowImport(engine, plan, { spaceId: SP, onProgress: (dn) => progress.push(dn) });
    expect(r1).toEqual({ recorded: 4, existing: 0, total: 4, failed: false });
    expect(progress).toEqual([1, 2, 3, 4]);
    const st = engine.state(SP);
    const cats = Object.values(st.category);
    expect(cats).toHaveLength(2);
    const food = cats.find((c) => c.name === 'Food')!;
    expect(food.id).toBe(await deterministicId(`rowcat|${SP}|food`));
    expect(food).toMatchObject({ icon: '📦', color: '#78909c' });
    const txs = Object.values(st.tx);
    expect(txs).toHaveLength(4);
    expect(txs.filter((t) => t.categoryId === food.id)).toHaveLength(2);
    expect(txs.find((t) => t.note === 'Kiosk')!.categoryId).toBe('cat-old');
    expect(txs.find((t) => t.kind === 'income')).not.toHaveProperty('categoryId');
    const r2 = await commitRowImport(engine, plan, { spaceId: SP });
    expect(r2).toEqual({ recorded: 0, existing: 4, total: 4, failed: false });
    expect(Object.values(engine.state(SP).category)).toHaveLength(2);
    expect(Object.values(engine.state(SP).tx)).toHaveLength(4);
  });

  it('retry after a failure does not duplicate categories', async () => {
    const { engine, failAttempts } = fakeEngine({ [SP]: [meta()] });
    failAttempts(3); // categories (2) recorded, first tx fails
    const plan = planRowImport(items, opts(choices));
    const r1 = await commitRowImport(engine, plan, { spaceId: SP });
    expect(r1.failed).toBe(true);
    expect(r1.recorded).toBe(0);
    const r2 = await commitRowImport(engine, plan, { spaceId: SP });
    expect(r2).toEqual({ recorded: 4, existing: 0, total: 4, failed: false });
    expect(Object.values(engine.state(SP).category)).toHaveLength(2);
  });

  it('re-adds deleted (tombstoned) records under #1 and counts them as existing afterwards', async () => {
    const { engine } = fakeEngine({ [SP]: [meta()] });
    const plan = planRowImport([row('2024-01-05', -420, 'Bakery', '')], opts());
    await commitRowImport(engine, plan, { spaceId: SP });
    const key = await deterministicId(plan.records[0].seed);
    expect(engine.state(SP).tx[key]).toBeDefined();
    await engine.record(SP, { op: 'del', type: 'tx', key });
    expect(engine.state(SP).tx[key]).toBeUndefined();
    const r = await commitRowImport(engine, plan, { spaceId: SP });
    expect(r).toEqual({ recorded: 1, existing: 0, total: 1, failed: false });
    const key1 = await deterministicId(plan.records[0].seed + '#1');
    expect(engine.state(SP).tx[key1]).toMatchObject({ amount: 420, note: 'Bakery', imported: true });
    expect(await commitRowImport(engine, plan, { spaceId: SP })).toEqual({ recorded: 0, existing: 1, total: 1, failed: false });
    expect(Object.values(engine.state(SP).tx)).toHaveLength(1);
  });

  it('does not reuse or un-archive an archived category at the deterministic id', async () => {
    const catKey = await deterministicId(`rowcat|${SP}|food`);
    const { engine } = fakeEngine({ [SP]: [meta(), put('category', catKey, { name: 'Food', icon: 'x', color: '#000', archived: true })] });
    const plan = planRowImport([row('2024-01-05', -420, 'Bakery', 'Food')], opts({ Food: { kind: 'new', name: 'Food' } }));
    expect(await commitRowImport(engine, plan, { spaceId: SP })).toEqual({ recorded: 1, existing: 0, total: 1, failed: false });
    const st = engine.state(SP);
    expect(st.category[catKey].archived).toBe(true);
    const key1 = await deterministicId(`rowcat|${SP}|food#1`);
    expect(st.category[key1]).toMatchObject({ name: 'Food' });
    expect(st.category[key1].archived).toBeUndefined();
    expect(Object.values(st.tx)[0].categoryId).toBe(key1);
    // a re-run reuses the #1 category
    expect(await commitRowImport(engine, plan, { spaceId: SP })).toEqual({ recorded: 0, existing: 1, total: 1, failed: false });
    expect(Object.values(engine.state(SP).category)).toHaveLength(2);
  });

  it('re-creates a deleted new category under a #1 id', async () => {
    const { engine } = fakeEngine({ [SP]: [meta()] });
    const catKey = await deterministicId(`rowcat|${SP}|food`);
    await engine.record(SP, { op: 'del', type: 'category', key: catKey });
    const plan = planRowImport([row('2024-01-05', -420, 'Bakery', 'Food')], opts({ Food: { kind: 'new', name: 'Food' } }));
    const r = await commitRowImport(engine, plan, { spaceId: SP });
    expect(r.failed).toBe(false);
    const cat = Object.values(engine.state(SP).category);
    expect(cat).toHaveLength(1);
    expect(cat[0].id).toBe(await deterministicId(`rowcat|${SP}|food#1`));
    expect(Object.values(engine.state(SP).tx)[0].categoryId).toBe(cat[0].id);
  });
});
