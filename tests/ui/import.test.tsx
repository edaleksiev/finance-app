// @vitest-environment jsdom
import writeExcelFile from 'write-excel-file/universal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Import } from '../../src/ui/screens/Import';
import { resetStoreForTests } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import { fakeEngine, metaEv, session } from './fake';

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
});
afterEach(cleanup);

const hdr = (y: number, m: number, d: number) => ({ value: new Date(y, m - 1, d), type: Date, format: 'yyyy-mm-dd' });
const n = (v: number) => ({ value: v, type: Number });

describe('Import wizard', () => {
  it('maps, previews against sheet totals and commits idempotently', async () => {
    const blob = await writeExcelFile([{
      sheet: 'Data',
      data: [
        [null, hdr(2026, 8, 26), hdr(2026, 9, 26), hdr(2026, 10, 26)],
        [{ value: 'A', type: String }, n(40), n(40), n(40)],
        [{ value: 'B', type: String }, n(12.5), n(7), n(9)],
      ],
    }] as never).toBlob();
    const file = new File([blob], 'x.xlsx');
    const members = [{ userId: 'u1', displayName: 'User A' }];
    const { engine, calls } = fakeEngine({ s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 26, members })] });
    render(<Import engine={engine} session={session(['s1'])} />);
    fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [file] } });
    await screen.findByText('Preview');
    // frequent amount suggestion adds a rule
    fireEvent.click(screen.getByRole('button', { name: /Add rule for .* \(3 periods\)/ }));
    const rule = screen.getByRole('group', { name: 'Rule 1' });
    fireEvent.change(within(rule).getByLabelText('Action'), { target: { value: 'skip' } });
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    // each period: sheet total = recorded + skipped
    expect(within(rows[0]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['2026-08', '1', '12,50 USD', '40,00 USD', '52,50 USD', '0,00 USD']);
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 records' }));
    await screen.findByText(/Done: 3 recorded, 0 already present/);
    expect(calls).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 records' }));
    await waitFor(() => expect(screen.getByText(/Done: 0 recorded, 3 already present/)).toBeTruthy());
    expect(calls).toHaveLength(3);
  });

  it('a summary row recorded as income offers no category; as an expense it does', async () => {
    const blob = await writeExcelFile([{ sheet: 'Data', data: [[null, hdr(2026, 8, 26)], [{ value: 'A', type: String }, n(40)]] }] as never).toBlob();
    const members = [{ userId: 'u1', displayName: 'User A' }];
    const { engine } = fakeEngine({ s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 26, members })] });
    render(<Import engine={engine} session={session(['s1'])} />);
    fireEvent.change(screen.getByLabelText('Workbook (.xlsx)'), { target: { files: [new File([blob], 'x.xlsx')] } });
    await screen.findByText('Preview');
    fireEvent.click(screen.getByRole('button', { name: 'Add summary row' }));
    const row = screen.getByLabelText('Record as').closest('fieldset') as HTMLElement;
    expect(within(row).queryByLabelText('Category')).toBeNull();
    fireEvent.change(within(row).getByLabelText('Record as'), { target: { value: 'expense' } });
    expect(within(row).queryByLabelText('Category')).not.toBeNull();
  });
});
