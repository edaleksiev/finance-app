// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Currency } from '../../src/ui/screens/Currency';
import { resetStoreForTests } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import { fakeEngine, metaEv, put, session } from './fake';

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
  location.hash = '';
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const members = [{ userId: 'u1', displayName: 'User A' }];
const meta = (currencies: string[]) => metaEv({ id: 's1', name: 'Space 1', currencies, baseCurrency: currencies[0], periodStartDay: 1, members });
const fixture = () =>
  fakeEngine({
    s1: [
      meta(['USD', 'EUR']),
      put('tx', 'i1', { kind: 'income', date: '2026-11-01', amount: 20000, currency: 'EUR', enteredBy: 'u1' }),
      put('exchange', 'x1', { date: '2026-11-02', fromAmount: 10000, fromCurrency: 'USD', toAmount: 35000, toCurrency: 'EUR', enteredBy: 'u1' }),
      put('exchange', 'x2', { date: '2026-11-05', fromAmount: 10000, fromCurrency: 'USD', toAmount: 36000, toCurrency: 'EUR', enteredBy: 'u1' }),
      put('transfer', 'tr1', { transferId: 'T', direction: 'in', counterpartSpaceId: 's2', date: '2026-11-03', amount: 5000, currency: 'USD', enteredBy: 'u1' }),
      put('transfer', 'tr2', { transferId: 'U', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-03', amount: 7000, currency: 'USD', enteredBy: 'u1' }),
      // one installment due in the period
      put('debt', 'd1', { name: 'Debt 1', currency: 'EUR', total: 60000, installment: 30000, count: 2, firstDue: '2026-11-15', dueDay: 15 }),
    ],
  });
const type = (label: string | RegExp, v: string) => fireEvent.input(screen.getByLabelText(label), { target: { value: v } });

describe('Currency', () => {
  it('shows in-transfers, exchanges with rates, balances and average rate', () => {
    const { engine } = fixture();
    render(<Currency spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect(screen.getByText(/2026-11-03/)).toBeTruthy();
    expect(screen.getByText('50,00 USD')).toBeTruthy(); // only the in leg
    expect(within(screen.getByTestId('ex-x1')).getByText('Rate 3,5000')).toBeTruthy();
    expect(within(screen.getByTestId('ex-x2')).getByText(/2026-11-05/)).toBeTruthy();
    expect(screen.getByTestId('avg-USD-EUR').textContent).toBe('USD → EUR: 3,5500');
    // balances: USD 50 - 70 - 200 = -220; EUR 200 + 710 = 910
    expect(screen.getByText('-220,00 USD')).toBeTruthy();
    expect(screen.getByText('910,00 €')).toBeTruthy();
  });

  it('calculator defaults to the last exchange rate and shows covered/uncovered rows and the shortfall', () => {
    const { engine } = fixture();
    render(<Currency spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect((screen.getByLabelText('Rate') as HTMLInputElement).value).toBe('3,6000');
    // available = 910 + 0 converted = 910 EUR; due 300 (11-15) + 300 (11-20)? only the 11-15 row and a second one at 12-15 outside the period
    type('Amount to send', '100');
    const calc = screen.getByTestId('calc');
    expect(within(calc).getByText('360,00 €')).toBeTruthy(); // converted
    expect(within(calc).getByText('1.270,00 €')).toBeTruthy(); // available
    expect(within(calc).getAllByTestId('due-covered').length).toBe(1);
    expect(within(calc).getByText(/Surplus: 970,00 €/)).toBeTruthy();
  });

  it('reports uncovered rows and shortfall when funds are short', () => {
    const { engine } = fakeEngine({
      s1: [
        meta(['USD', 'EUR']),
        put('exchange', 'x1', { date: '2026-11-02', fromAmount: 1000, fromCurrency: 'USD', toAmount: 1000, toCurrency: 'EUR', enteredBy: 'u1' }),
        put('debt', 'd1', { name: 'Debt 1', currency: 'EUR', total: 100000, installment: 20000, count: 5, firstDue: '2026-10-25', dueDay: 25 }),
        put('debt', 'd2', { name: 'Debt 2', currency: 'EUR', total: 30000, installment: 30000, count: 1, firstDue: '2026-11-28', dueDay: 28 }),
      ],
    });
    render(<Currency spaceId="s1" engine={engine} session={session(['s1'])} />);
    // balance EUR = +10; due in period: d1 10-25 (200), d1 11-25 (200), d2 11-28 (300) = 700
    type('Amount to send', '100');
    type('Rate', '1');
    const calc = screen.getByTestId('calc');
    expect(within(calc).queryAllByTestId('due-covered').length).toBe(0);
    expect(within(calc).getAllByTestId('due-uncovered').length).toBe(3);
    expect(within(calc).getByText(/Shortfall: 590,00 €/)).toBeTruthy();
  });

  it('shows no error until the amount is typed', () => {
    const { engine } = fixture();
    render(<Currency spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect(screen.queryByRole('alert')).toBeNull();
    type('Amount to send', '0');
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('parses a comma-decimal rate and rejects invalid rate or amount', () => {
    const { engine } = fixture();
    render(<Currency spaceId="s1" engine={engine} session={session(['s1'])} />);
    type('Amount to send', '1000');
    type('Rate', '35,4321');
    expect(within(screen.getByTestId('calc')).getByText('35.432,10 €')).toBeTruthy();
    type('Rate', '35.4321');
    expect(within(screen.getByTestId('calc')).getByText('35.432,10 €')).toBeTruthy();
    for (const bad of ['0', '-3', 'abc', '1e3', '']) {
      type('Rate', bad);
      expect(screen.queryByTestId('calc')).toBeNull();
    }
    type('Rate', '2');
    type('Amount to send', '0');
    expect(screen.queryByTestId('calc')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('redirects to the dashboard for a single-currency space', async () => {
    const { engine } = fakeEngine({ s1: [meta(['USD'])] });
    render(<Currency spaceId="s1" engine={engine} session={session(['s1'])} />);
    await waitFor(() => expect(location.hash).toBe('#/s/s1'));
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });
});
