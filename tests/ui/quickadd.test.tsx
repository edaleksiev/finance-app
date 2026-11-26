// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { QuickAdd } from '../../src/ui/screens/QuickAdd';
import { resetStoreForTests } from '../../src/ui/store';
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
afterEach(cleanup);

const amount = (v: string) => fireEvent.input(screen.getAllByRole('textbox')[0], { target: { value: v } });
const saveBtn = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;

describe('QuickAdd', () => {
  it('saves an expense with parsed minor units', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1', 's2', 'adm'])} />);
    const input = screen.getAllByRole('textbox')[0] as HTMLInputElement;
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
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1', 's2', 'adm'])} />);
    amount('0,5');
    expect(screen.getByText('Reads as 0,50 USD')).toBeTruthy();
    amount('1.234');
    expect(screen.getByText('Reads as 1.234,00 USD')).toBeTruthy();
    amount('0,500');
    expect(screen.queryByText(/Reads as/)).toBeNull();
  });

  it('disables save for invalid or zero amounts', () => {
    const { engine } = fakeEngine(seed());
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1'])} />);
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
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1', 's2', 'adm'])} />);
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
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Exchange' }));
    amount('100');
    fireEvent.input(screen.getAllByRole('textbox')[1], { target: { value: '92,5' } });
    expect(screen.getByText('Rate: 0,9250')).toBeTruthy();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ type: 'exchange', data: { fromAmount: 10000, fromCurrency: 'USD', toAmount: 9250, toCurrency: 'EUR' } });
  });

  it('debt payment prefills the next installment and writes a debt expense', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Debt payment' }));
    expect((screen.getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('25,00');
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
});

describe('QuickAdd robustness', () => {
  it('transfer retry after a failed in-leg reuses ids and writes only the missing leg', async () => {
    const { engine, calls, failAttempts } = fakeEngine(seed());
    failAttempts(2);
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1', 's2'])} />);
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

  it('requires a valid date', () => {
    const { engine } = fakeEngine(seed());
    const { container } = render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1'])} />);
    amount('10');
    expect(saveBtn().disabled).toBe(false);
    fireEvent.input(container.querySelector('input[type=date]')!, { target: { value: '' } });
    expect(saveBtn().disabled).toBe(true);
  });

  it('two rapid clicks make one record call', async () => {
    const { engine, calls } = fakeEngine(seed());
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1'])} />);
    amount('10');
    const b = saveBtn();
    fireEvent.click(b);
    fireEvent.click(b);
    await screen.findByText('Saved');
    expect(calls.length).toBe(1);
  });

  it('clears the debt prefill when leaving the debt tab', () => {
    const { engine } = fakeEngine(seed());
    render(<QuickAdd spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Debt payment' }));
    expect((screen.getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('25,00');
    fireEvent.click(screen.getByRole('tab', { name: 'Expense' }));
    expect((screen.getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('');
  });
});
