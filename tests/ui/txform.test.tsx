// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { TxForm } from '../../src/ui/screens/TxForm';
import { resetStoreForTests, setScope } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import { fakeEngine, metaEv, put, session } from './fake';

const members = [{ userId: 'u1', displayName: 'User A' }];
const seed = (currencies = ['USD']) => ({
  s1: [
    metaEv({ id: 's1', name: 'Space 1', currencies, baseCurrency: currencies[0], periodStartDay: 1, members }),
    put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
    put('debt', 'd1', { name: 'Loan 1', currency: 'USD', total: 10000, installment: 2500, count: 4, firstDue: '2026-01-01', dueDay: 5 }),
  ],
  s2: [metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members })],
});

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
  location.hash = '';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const amount = (v: string) => fireEvent.input(screen.getAllByRole('textbox')[1], { target: { value: v } });
const saveBtn = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('TxForm (migrated from QuickAdd)', () => {
  it('saves an expense with parsed minor units', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1', 's2', 'adm'])} />);
    const input = screen.getAllByRole('textbox')[1] as HTMLInputElement;
    expect(input.getAttribute('inputmode')).toBe('decimal');
    amount('23,40');
    fireEvent.click(screen.getByRole('button', { name: /Food/ }));
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].spaceId).toBe('s1');
    expect(calls[0].e).toMatchObject({ op: 'put', type: 'tx', data: { kind: 'expense', amount: 2340, currency: 'USD', categoryId: 'c1', enteredBy: 'u1' } });
    expect(calls[0].e.key).toBeTruthy();
    expect(screen.queryByLabelText('Currency')).toBeNull();
  });

  it('echoes how the typed amount is read', () => {
    const { engine } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1', 's2', 'adm'])} />);
    amount('0,5');
    expect(screen.getByText('Reads as 0,50 USD')).toBeTruthy();
    amount('1.234');
    expect(screen.getByText('Reads as 1.234,00 USD')).toBeTruthy();
    amount('0,500');
    expect(screen.queryByText(/Reads as/)).toBeNull();
  });

  it('disables save for invalid or zero amounts', () => {
    const { engine } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect(saveBtn().disabled).toBe(true);
    amount('abc');
    expect(saveBtn().disabled).toBe(true);
    amount('0');
    expect(saveBtn().disabled).toBe(true);
    amount('1.234,56');
    expect(saveBtn().disabled).toBe(false);
  });

  it('transfer writes two legs with one transferId in two spaces', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1', 's2', 'adm'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Transfer' }));
    amount('100');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(2));
    const [out, inn] = calls;
    expect(out.spaceId).toBe('s1');
    expect(inn.spaceId).toBe('s2');
    expect(out.e.type).toBe('transfer');
    expect(out.e.data).toMatchObject({ direction: 'out', counterpartSpaceId: 's2', amount: 10000, currency: 'USD' });
    expect(inn.e.data).toMatchObject({ direction: 'in', counterpartSpaceId: 's1', amount: 10000, currency: 'USD' });
    expect(out.e.data!.transferId).toBe(inn.e.data!.transferId);
    expect(out.e.key).not.toBe(inn.e.key);
  });

  it('exchange shows the rate and writes an exchange event', async () => {
    const { engine, calls } = fakeEngine(seed(['USD', 'EUR']));
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Exchange' }));
    amount('100');
    fireEvent.input(screen.getAllByRole('textbox')[2], { target: { value: '92,5' } });
    expect(screen.getByText('Rate: 0,9250')).toBeTruthy();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ type: 'exchange', data: { fromAmount: 10000, fromCurrency: 'USD', toAmount: 9250, toCurrency: 'EUR' } });
  });

  it('debt payment prefills the next installment and writes a debt expense', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Debt payment' }));
    expect((screen.getAllByRole('textbox')[1] as HTMLInputElement).value).toBe('25,00');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ type: 'tx', data: { kind: 'expense', amount: 2500, currency: 'USD', debtId: 'd1' } });
  });
});

describe('last used space', () => {
  it('is kept in memory only in ephemeral mode and never touches IndexedDB', async () => {
    const { chooseMode } = await import('../../src/ui/store');
    const { loadLastSpace, saveLastSpace } = await import('../../src/ui/components/SpacePicker');
    chooseMode('ephemeral');
    const { deviceCache } = await import('../../src/ui/store');
    expect(deviceCache()).toBeNull();
    await saveLastSpace('s2');
    expect(await loadLastSpace()).toBe('s2');
  });

  it('a saved add remembers its space; the next form starts there', async () => {
    const { engine, calls } = fakeEngine(seed());
    const { unmount } = render(<TxForm engine={engine} session={session(['s1', 's2'])} />);
    fireEvent.change(screen.getByLabelText('Space'), { target: { value: 's2' } });
    amount('5');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].spaceId).toBe('s2');
    unmount();
    render(<TxForm engine={engine} session={session(['s1', 's2'])} />);
    await waitFor(() => expect((screen.getByLabelText('Space') as HTMLSelectElement).value).toBe('s2'));
  });
});

describe('TxForm robustness (migrated)', () => {
  it('transfer retry after a failed in-leg reuses ids and writes only the missing leg', async () => {
    const { engine, calls, failAttempts } = fakeEngine(seed());
    failAttempts(2);
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1', 's2'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Transfer' }));
    amount('100');
    fireEvent.click(saveBtn());
    expect(await screen.findByText(/partially saved/i)).toBeTruthy();
    expect(calls.length).toBe(1);
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].spaceId).toBe('s2');
    expect(calls[1].e.data!.transferId).toBe(calls[0].e.data!.transferId);
    expect(calls[1].e.data).toMatchObject({ direction: 'in', counterpartSpaceId: 's1' });
    await screen.findByText('Saved');
    // a fresh transfer afterwards gets a new id
    amount('50');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(4));
    expect(calls[2].e.data!.transferId).not.toBe(calls[0].e.data!.transferId);
  });

  it('a failed save shows an alert', async () => {
    const { engine, calls, failAttempts } = fakeEngine(seed());
    failAttempts(1);
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    amount('10');
    fireEvent.click(saveBtn());
    expect((await screen.findByRole('alert')).textContent).toBe('Could not save');
    expect(calls.length).toBe(0);
  });

  it('requires a valid date', () => {
    const { engine } = fakeEngine(seed());
    const { container } = render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    amount('10');
    expect(saveBtn().disabled).toBe(false);
    fireEvent.input(container.querySelector('input[type=date]')!, { target: { value: '' } });
    expect(saveBtn().disabled).toBe(true);
  });

  it('two rapid clicks make one record call', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    amount('10');
    const b = saveBtn();
    fireEvent.click(b);
    fireEvent.click(b);
    await screen.findByText('Saved');
    expect(calls.length).toBe(1);
  });

  it('clears the debt prefill when leaving the debt tab', () => {
    const { engine } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Debt payment' }));
    expect((screen.getAllByRole('textbox')[1] as HTMLInputElement).value).toBe('25,00');
    fireEvent.click(screen.getByRole('tab', { name: 'Expense' }));
    expect((screen.getAllByRole('textbox')[1] as HTMLInputElement).value).toBe('');
  });
});

describe('TxForm scope and prefill', () => {
  it('space options are the scope spaces only (never the admin space)', () => {
    const { engine } = fakeEngine({ ...seed(), adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members })] });
    render(<TxForm engine={engine} session={session(['s1', 's2', 'adm'])} />);
    const opts = within(screen.getByLabelText('Space')).getAllByRole('option').map((o) => o.textContent);
    expect(opts).toEqual(['Space 1', 'Space 2']);
  });

  it('single-space scope: no space picker, saves to the scope space; a transfer can still go to another held space', async () => {
    setScope({ kind: 'space', spaceId: 's2' });
    const { engine, calls } = fakeEngine(seed());
    render(<TxForm engine={engine} session={session(['s1', 's2'])} />);
    expect(screen.queryByLabelText('Space')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Transfer' }));
    expect((screen.getByLabelText('Transfer to') as HTMLSelectElement).value).toBe('s1');
    amount('10');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls.map((c) => c.spaceId)).toEqual(['s2', 's1']);
  });

  it('starts on the given date', async () => {
    const { engine, calls } = fakeEngine(seed());
    const { container } = render(<TxForm spaceId="s1" initialDate="2026-12-03" engine={engine} session={session(['s1'])} />);
    expect((container.querySelector('input[type=date]') as HTMLInputElement).value).toBe('2026-12-03');
    amount('10');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e.data).toMatchObject({ date: '2026-12-03' });
  });

  it('debt payment prefill comes from the unpaid schedule and links the open recurring item of its period', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T12:00:00') });
    const { engine, calls } = fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 35000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20 }),
        put('recurring', 'r1', { name: 'Debt 1', kind: 'expense', amount: 10000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2026-12', debtId: 'd1' }),
        put('tx', 'p1', { kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', debtId: 'd1', enteredBy: 'u1' }),
        put('tx', 'p2', { kind: 'expense', date: '2026-10-20', amount: 10000, currency: 'USD', debtId: 'd1', enteredBy: 'u1' }),
        put('tx', 'p3', { kind: 'expense', date: '2026-11-02', amount: 10000, currency: 'USD', debtId: 'd1', enteredBy: 'u1' }),
      ],
    });
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Debt payment' }));
    // three of four paid: the last installment is the remaining 50,00
    expect((screen.getAllByRole('textbox')[1] as HTMLInputElement).value).toBe('50,00');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e.data).toMatchObject({ debtId: 'd1', amount: 5000, recurringId: 'r1', recurringPeriod: '2026-11' });
  });
});

describe('TxForm field order and income', () => {
  const order = (c: Element, sels: string[]) => {
    const els = sels.map((q) => c.querySelector(q) as Element);
    els.forEach((e) => expect(e).toBeTruthy());
    for (let i = 1; i < els.length; i++) expect(els[i - 1].compareDocumentPosition(els[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  };

  it('expense: type tabs, then date and note, then amount, then the category grid', () => {
    const { engine } = fakeEngine(seed());
    const { container } = render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    order(container, ['.txf-modes', 'input[type=date]', 'input[type=text]:not([inputmode])', '.txf-amount', '.txf-cats']);
  });

  it('transfer, exchange and debt payment keep date and note before the amount', () => {
    const { engine } = fakeEngine(seed(['USD', 'EUR']));
    const { container } = render(<TxForm spaceId="s1" engine={engine} session={session(['s1', 's2'])} />);
    for (const name of ['Transfer', 'Exchange', 'Debt payment']) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(name) }));
      order(container, ['.txf-modes', 'input[type=date]', '.txf-amount']);
    }
  });

  it('income has no category grid and saves without a categoryId', async () => {
    const { engine, calls } = fakeEngine(seed());
    const { container } = render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: /Income/ }));
    expect(container.querySelector('.txf-cats')).toBeNull();
    expect(screen.queryByRole('button', { name: /Food/ })).toBeNull();
    order(container, ['.txf-modes', 'input[type=date]', '.txf-amount']);
    amount('50');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ type: 'tx', data: { kind: 'income', amount: 5000 } });
    expect((calls[0].e as { data: Record<string, unknown> }).data).not.toHaveProperty('categoryId');
  });

  it('a category picked in expense mode is not carried into an income', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<TxForm spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('button', { name: /Food/ }));
    fireEvent.click(screen.getByRole('tab', { name: /Income/ }));
    amount('10');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect((calls[0].e as { data: Record<string, unknown> }).data).not.toHaveProperty('categoryId');
  });
});
