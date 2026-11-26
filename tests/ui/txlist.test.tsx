// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { TxList } from '../../src/ui/screens/TxList';
import { resetStoreForTests } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import { fakeEngine, metaEv, put, session } from './fake';

const members = [{ userId: 'u1', displayName: 'User A' }, { userId: 'u2', displayName: 'User B' }];
const tx = (id: string, date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind: 'expense', date, amount, currency: 'USD', enteredBy: 'u1', ...extra });

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const setup = () =>
  fakeEngine({
    s1: [
      metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
      put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
      put('category', 'c2', { name: 'Fuel', icon: 'G', color: '#fff' }),
      tx('t1', '2026-11-02', 1000, { categoryId: 'c1', note: 'first' }),
      tx('t2', '2026-11-05', 2000, { note: 'second', enteredBy: 'u2' }),
      tx('t3', '2026-11-05', 3000, { note: 'third' }),
      put('tx', 't4', { kind: 'income', date: '2026-11-08', amount: 5000, currency: 'USD', enteredBy: 'u1' }),
      tx('old', '2026-10-05', 700, { note: 'old' }),
    ],
  });
const view = (engine: ReturnType<typeof fakeEngine>['engine']) => render(<TxList spaceId="s1" engine={engine} session={session(['s1'])} />);

describe('TxList', () => {
  it('groups by day newest first within the period and shows names', () => {
    const { engine } = setup();
    view(engine);
    const heads = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(heads).toEqual(['2026-11-08', '2026-11-05', '2026-11-02']);
    expect(screen.queryByText('old')).toBeNull();
    expect(screen.getAllByText('Visible to: User A, User B').length).toBe(4);
    expect(screen.getAllByText('By User B').length).toBe(1);
    fireEvent.click(screen.getByLabelText('Previous period'));
    expect(screen.getByText('old')).toBeTruthy();
  });

  it('filters by text and type', () => {
    const { engine } = setup();
    view(engine);
    fireEvent.input(screen.getByLabelText('Search notes'), { target: { value: 'SEC' } });
    expect(screen.getByText('second')).toBeTruthy();
    expect(screen.queryByText('first')).toBeNull();
    fireEvent.input(screen.getByLabelText('Search notes'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'income' } });
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.getAllByTestId(/^tx-/).length).toBe(1);
  });

  it('bulk set category emits one patch per selected tx', async () => {
    const { engine, calls } = setup();
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    for (const id of ['t2', 't3']) fireEvent.click(within(screen.getByTestId(`tx-${id}`)).getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Set category'), { target: { value: 'c2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls.map((c) => c.e)).toEqual([
      { op: 'patch', type: 'tx', key: 't2', data: { categoryId: 'c2' } },
      { op: 'patch', type: 'tx', key: 't3', data: { categoryId: 'c2' } },
    ]);
  });

  it('edit patches only changed fields; delete needs an in-page confirm', async () => {
    const { engine, calls } = setup();
    const confirm = vi.spyOn(window, 'confirm');
    view(engine);
    fireEvent.click(within(screen.getByTestId('tx-t1')).getByRole('button'));
    const dlg = screen.getByRole('dialog');
    expect((within(dlg).getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(within(dlg).getAllByRole('textbox')[0], { target: { value: '12,50' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toEqual({ op: 'patch', type: 'tx', key: 't1', data: { amount: 1250 } });

    fireEvent.click(within(screen.getByTestId('tx-t1')).getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(calls.length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].e).toEqual({ op: 'del', type: 'tx', key: 't1' });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('TxList robustness', () => {
  it('bulk failure shows an error, keeps selection, no unhandled rejection', async () => {
    const { engine, calls, failAttempts } = setup();
    failAttempts(1);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    for (const id of ['t2', 't3']) fireEvent.click(within(screen.getByTestId(`tx-${id}`)).getByRole('checkbox'));
    fireEvent.change(screen.getByLabelText('Set category'), { target: { value: 'c2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('2 selected')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(calls.length).toBe(0);
  });

  it('edit save failure keeps the sheet open with an error; double click saves once', async () => {
    const { engine, calls, failAttempts } = setup();
    failAttempts(1);
    view(engine);
    fireEvent.click(within(screen.getByTestId('tx-t1')).getByRole('button'));
    const dlg = screen.getByRole('dialog');
    fireEvent.input(within(dlg).getAllByRole('textbox')[0], { target: { value: '12,50' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    expect(await within(dlg).findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeTruthy();
    const b = within(dlg).getByRole('button', { name: 'Save changes' });
    fireEvent.click(b);
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.length).toBe(1);
  });

  it('transfer delete retry finishes the missing counterpart del', async () => {
    const m = [{ userId: 'u1', displayName: 'User A' }];
    const { engine, calls, failAttempts } = fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members: m }),
        put('transfer', 'l1', { transferId: 'T', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-03', amount: 1000, currency: 'USD', enteredBy: 'u1' }),
      ],
      s2: [
        metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members: m }),
        put('transfer', 'l2', { transferId: 'T', direction: 'in', counterpartSpaceId: 's1', date: '2026-11-03', amount: 1000, currency: 'USD', enteredBy: 'u1' }),
      ],
    });
    failAttempts(2);
    view(engine);
    fireEvent.click(within(screen.getByTestId('tx-l1')).getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.state('s2').transfer['l2']).toBeUndefined();
    expect(engine.state('s1').transfer['l1']).toBeUndefined();
    expect(calls.filter((c) => c.spaceId === 's2').length).toBe(1);
  });

  it('clears the selection when a filter changes', () => {
    const { engine } = setup();
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(within(screen.getByTestId('tx-t2')).getByRole('checkbox'));
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.input(screen.getByLabelText('Search notes'), { target: { value: 'x' } });
    expect(screen.getByText('0 selected')).toBeTruthy();
  });
});
