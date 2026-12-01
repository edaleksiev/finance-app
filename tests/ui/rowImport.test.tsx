// @vitest-environment jsdom
import writeExcelFile from 'write-excel-file/universal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Import } from '../../src/ui/screens/Import';
import { resetStoreForTests, setScope } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import { fakeEngine, metaEv, put, session } from './fake';

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
});
afterEach(cleanup);

const s = (v: string) => ({ value: v, type: String });
const num = (v: number) => ({ value: v, type: Number });
const HEAD = [s('Date'), s('Description'), s('Amount'), s('Currency'), s('Category')];
const DATA = [
  [s('2026-03-02'), s('Shop A'), num(-10.5), s('USD'), s('Food')],
  [s('2026-03-05'), s('Cinema'), num(-20), s('USD'), s('Fun')],
  [s('2026-03-09'), s('Odd'), num(-3), s('USD'), s('')],
  [s('2026-04-01'), s('Salary'), num(100), s('USD'), s('Pay')],
  [s('2026-04-02'), s('Abroad'), num(-7), s('JPY'), s('Food')],
  [s('Total'), s(''), num(63.5), s(''), s('')],
];
async function book(sheets: { sheet: string; data: unknown[][] }[]) {
  return new File([await writeExcelFile(sheets as never).toBlob()], 'x.xlsx');
}
const members = [{ userId: 'u1', displayName: 'User A' }];
const setup = (extra: ReturnType<typeof put>[] = [put('category', 'c-food', { name: 'food', icon: 'x', color: '#000' })]) =>
  fakeEngine({ s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }), ...extra] });

async function open(file: File, eng = setup()) {
  render(<Import engine={eng.engine} session={session(['s1'])} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }));
  fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [file] } });
  await screen.findByText('Preview');
  return eng;
}
const value = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;

describe('Import kind switch', () => {
  it('starts on the period table flow and switches to the transaction list', () => {
    render(<Import engine={setup().engine} session={session(['s1'])} />);
    expect(screen.getByRole('radio', { name: 'Period table (old layout)' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('Workbook (.xlsx)')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }));
    expect(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('Amount rules')).toBeNull();
  });
});

describe('Row import', () => {
  it('prefills columns from detection, defaults the mapping and previews per month and currency', async () => {
    await open(await book([{ sheet: 'Data', data: [HEAD, ...DATA] }]));
    expect(value('Date column')).toBe('0');
    expect(value('Amount column')).toBe('2');
    expect(value('Description column')).toBe('1');
    expect(value('Currency column')).toBe('3');
    expect(value('Category column')).toBe('4');
    // exact (case-insensitive) name -> existing, otherwise a new category with the file's name
    expect(value('Category for Food')).toBe('e:c-food');
    expect(value('Category for Fun')).toBe('new');
    expect((screen.getByLabelText('New category name for Fun') as HTMLInputElement).value).toBe('Fun');
    expect(value('Category for (none)')).toBe('new');
    const rows = screen.getAllByRole('row').map((r) => within(r).queryAllByRole('cell').map((c) => c.textContent));
    expect(rows).toContainEqual(['2026-03', 'USD', '3', '0,00 USD', '-33,50 USD', '-33,50 USD']);
    expect(rows).toContainEqual(['2026-04', 'USD', '1', '100,00 USD', '0,00 USD', '100,00 USD']);
    expect(screen.getByText(/1 row skipped\. 1 without a valid date/)).toBeTruthy();
    expect(screen.getByText(/1 row skipped because its currency \(JPY\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import 4 records' })).toBeTruthy();
    // counts and totals of a category cover only the rows that will import (the JPY row is excluded)
    const food = screen.getByText('Food', { selector: 'strong' }).parentElement as HTMLElement;
    expect(food.textContent).toBe('Food1 row: income 0,00 USD, expenses -10,50 USD');
  });

  it('shows one line per currency in a mapping row, never summed', async () => {
    const eng = fakeEngine({ s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD', 'EUR'], baseCurrency: 'USD', periodStartDay: 1, members })] });
    const data = [HEAD, [s('2026-03-02'), s('A'), num(-10), s('USD'), s('Food')], [s('2026-03-03'), s('B'), num(-5), s('EUR'), s('Food')], [s('2026-03-04'), s('C'), num(-1), s('EUR'), s('Food')]];
    await open(await book([{ sheet: 'Data', data }]), eng);
    const food = screen.getByText('Food', { selector: 'strong' }).parentElement as HTMLElement;
    expect(Array.from(food.querySelectorAll('.mg-map-meta')).map((e) => e.textContent)).toEqual(['2 rows: income 0,00 €, expenses -6,00 €', '1 row: income 0,00 USD, expenses -10,00 USD']);
  });

  it('a chosen member who is not in the newly chosen space falls back to me', async () => {
    const m2 = [...members, { userId: 'u2', displayName: 'User B' }];
    const eng = fakeEngine({
      s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members: m2 })],
      s2: [metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members })],
    });
    render(<Import engine={eng.engine} session={session(['s1', 's2'])} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }));
    fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [await book([{ sheet: 'Data', data: [HEAD, DATA[0]] }])] } });
    await screen.findByText('Preview');
    fireEvent.change(screen.getByLabelText('Entered by'), { target: { value: 'u2' } });
    fireEvent.change(screen.getByLabelText('Target space'), { target: { value: 's2' } });
    expect(value('Entered by')).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 records' }));
    await screen.findByText(/Done: 1 recorded/);
    const tx = eng.calls.find((x) => x.e.type === 'tx')!;
    expect(tx.spaceId).toBe('s2');
    expect(tx.e.data).toMatchObject({ enteredBy: 'u1' });
  });

  it('changing a choice updates the preview', async () => {
    await open(await book([{ sheet: 'Data', data: [HEAD, ...DATA] }]));
    fireEvent.change(screen.getByLabelText('Category for Fun'), { target: { value: 'skip' } });
    expect(screen.getByRole('button', { name: 'Import 3 records' })).toBeTruthy();
    const rows = screen.getAllByRole('row').map((r) => within(r).queryAllByRole('cell').map((c) => c.textContent));
    expect(rows).toContainEqual(['2026-03', 'USD', '2', '0,00 USD', '-13,50 USD', '-13,50 USD']);
  });

  it('commits records and categories, then reports already present on a rerun', async () => {
    const { engine, calls } = await open(await book([{ sheet: 'Data', data: [HEAD, ...DATA] }]));
    fireEvent.click(screen.getByRole('button', { name: 'Import 4 records' }));
    await screen.findByText(/Done: 4 recorded, 0 already present/);
    expect(calls.filter((c) => c.e.type === 'tx')).toHaveLength(4);
    expect(Object.values(engine.state('s1').category).map((c) => c.name).sort()).toEqual(['Fun', 'food']);
    const before = calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Import 4 records' }));
    await waitFor(() => expect(screen.getByText(/Done: 0 recorded, 4 already present/)).toBeTruthy());
    expect(calls).toHaveLength(before);
  });

  it('defaults to the first sheet where columns are detected', async () => {
    render(<Import engine={setup().engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }));
    const file = await book([{ sheet: 'Notes', data: [[s('hello')]] }, { sheet: 'Data', data: [HEAD, ...DATA] }]);
    fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [file] } });
    await screen.findByText('Preview');
    expect(value('Sheet')).toBe('Data');
  });

  it('shows a message and allows manual columns when nothing is detected', async () => {
    render(<Import engine={setup().engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }));
    const file = await book([{ sheet: 'Raw', data: [[s('when'), s('how much')], [s('2026-05-01'), num(-4)]] }]);
    fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [file] } });
    await screen.findByText(/No header row with a date and an amount column/);
    fireEvent.change(screen.getByLabelText('Date column'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Amount column'), { target: { value: '1' } });
    await screen.findByText('Preview');
    expect(screen.getByRole('button', { name: 'Import 1 records' })).toBeTruthy();
  });

  it('a category with only positive rows defaults to Income and offers no name field', async () => {
    await open(await book([{ sheet: 'Data', data: [HEAD, ...DATA] }]));
    expect(value('Category for Pay')).toBe('income');
    expect(screen.queryByLabelText('New category name for Pay')).toBeNull();
    expect(screen.getByLabelText('New category name for Fun')).toBeTruthy();
  });

  it('explains rows skipped by the mapping', async () => {
    await open(await book([{ sheet: 'Data', data: [HEAD, ...DATA] }]));
    expect(screen.queryByText(/skipped by the category mapping/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Category for Fun'), { target: { value: 'skip' } });
    expect(screen.getByText('1 row skipped by the category mapping.')).toBeTruthy();
  });

  it('defaults the target space to the single space the view is scoped to', async () => {
    const eng = fakeEngine({
      s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members })],
      s2: [metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members })],
    });
    setScope({ kind: 'space', spaceId: 's2' });
    render(<Import engine={eng.engine} session={session(['s1', 's2'])} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Transaction list (one row per transaction)' }));
    fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [await book([{ sheet: 'Data', data: [HEAD, DATA[0]] }])] } });
    await screen.findByText('Preview');
    expect(value('Target space')).toBe('s2');
  });
});
