// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Dashboard } from '../../src/ui/screens/Dashboard';
import { Categories } from '../../src/ui/screens/Categories';
import { TxForm } from '../../src/ui/screens/TxForm';
import { Transactions } from '../../src/ui/screens/Transactions';
import { parseRoute } from '../../src/ui/router';
import { getState, resetStoreForTests, setScope } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import type { ScreenSession } from '../../src/ui/ctx';
import { fakeEngine, metaEv, put, session } from './fake';

const members = [{ userId: 'u1', displayName: 'User A' }, { userId: 'u2', displayName: 'User B' }];
const tx = (id: string, date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind: 'expense', date, amount, currency: 'USD', enteredBy: 'u1', ...extra });
const eur = (id: string, kind: 'income' | 'expense', date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind, date, amount, currency: 'EUR', enteredBy: 'u1', ...extra });

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
  location.hash = '';
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Used by the routing, Transactions and Categories tests below. */
const setup = () =>
  fakeEngine({
    s1: [
      metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
      put('category', 'c1', { name: 'Food', icon: 'F', color: '#ff0000' }),
      put('category', 'c2', { name: 'Fuel', icon: 'G', color: '#00ff00' }),
      put('tx', 'i1', { kind: 'income', date: '2026-11-01', amount: 100000, currency: 'USD', enteredBy: 'u2' }),
      tx('t1', '2026-11-02', 3000, { categoryId: 'c1' }),
      tx('t2', '2026-11-03', 1000, { categoryId: 'c2' }),
    ],
  });

const A = [members[0]];
/** Admin with a personal space (pay period from the 26th), a shared space and a two-currency space. */
const family = () =>
  fakeEngine({
    adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A })],
    p: [
      metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 26, members: A }),
      put('category', 'rent', { name: 'Rent', icon: 'R', color: '#5c6bc0' }),
      put('category', 'food', { name: 'Groceries', icon: 'G', color: '#4caf50' }),
      eur('sal', 'income', '2026-11-26', 300000, { note: 'Salary' }),
      eur('g1', 'expense', '2026-11-27', 6000, { categoryId: 'food' }),
      eur('old', 'expense', '2026-10-27', 90000, { categoryId: 'rent', note: 'Rent' }),
      put('recurring', 'r1', { name: 'Rent', kind: 'expense', amount: 90000, currency: 'EUR', categoryId: 'rent', dayOfMonth: 1, fromPeriod: '2026-11' }),
      put('debt', 'd1', { name: 'Car loan', currency: 'EUR', total: 600000, installment: 50000, count: 12, firstDue: '2026-12-10', dueDay: 10 }),
    ],
    sh: [
      metaEv({ id: 'sh', name: 'Shared space', kind: 'shared', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members }),
      eur('c', 'income', '2026-11-02', 40000, { enteredBy: 'u2', note: 'Contribution' }),
      eur('b', 'expense', '2026-11-05', 15000, { note: 'Big shop' }),
    ],
    fx: [
      metaEv({ id: 'fx', name: 'Second currency', currencies: ['EUR', 'TRY'], baseCurrency: 'EUR', periodStartDay: 26, members: A }),
      eur('e', 'income', '2026-11-26', 50000),
      put('tx', 'ty', { kind: 'income', date: '2026-11-26', amount: 100000, currency: 'TRY', enteredBy: 'u1' }),
      put('tx', 'tx2', { kind: 'expense', date: '2026-11-27', amount: 30000, currency: 'TRY', enteredBy: 'u1', note: 'Market' }),
    ],
  });
const admin = (): ScreenSession => ({ userId: 'u1', displayName: 'User A', keyring: { spaceIds: () => ['adm', 'p', 'sh', 'fx'] }, keyFile: { adminSpaceId: 'adm' } });
const member = (): ScreenSession => ({ userId: 'u2', displayName: 'User B', keyring: { spaceIds: () => ['sh'] }, keyFile: {} });
const dash = (engine: ReturnType<typeof fakeEngine>['engine'], s: ScreenSession = admin()) => render(<Dashboard engine={engine} session={s} />);

describe('Dashboard', () => {
  it('admin, All: balances per currency, never summed; the larger one leads', () => {
    const { engine } = family();
    dash(engine);
    expect(screen.getByRole('heading', { level: 2, name: 'All spaces' })).toBeTruthy();
    expect(screen.getByTestId('period').textContent).toBe('November 2026');
    const hero = screen.getByTestId('hero');
    // EUR: 3000 - 60 - 900 + 400 - 150 + 500 = 2790; TRY: 1000 - 300 = 700
    expect(within(hero).getByTestId('hero-primary').textContent).toContain('2.790,00 €');
    expect(within(hero).getByTestId('hero-chips').textContent).toContain('700,00 ₺');
    expect(hero.textContent).not.toContain('3.490');
    expect(hero.textContent).not.toContain('NaN');
  });

  it('stat cards: period income, expenses, savings and remaining loans in the chosen currency', () => {
    const { engine } = family();
    dash(engine);
    const stats = screen.getByTestId('stats');
    // November 2026 in EUR: income 3000 + 400 + 500, expenses 60 + 150
    expect(within(stats).getByTestId('stat-income').textContent).toContain('3.900,00 €');
    expect(within(stats).getByTestId('stat-expense').textContent).toContain('210,00 €');
    expect(within(stats).getByTestId('stat-savings').textContent).toContain('3.690,00 €');
    expect(within(stats).getByTestId('stat-loans').textContent).toContain('6.000,00 €');
    fireEvent.click(screen.getByRole('radio', { name: 'TRY' }));
    expect(within(stats).getByTestId('stat-income').textContent).toContain('1.000,00 ₺');
    expect(within(stats).getByTestId('stat-expense').textContent).toContain('300,00 ₺');
    expect(within(stats).getByTestId('stat-loans').textContent).toContain('0,00 ₺');
    // the hero follows the switcher; the other currencies move to the chips
    expect(screen.getByTestId('hero-primary').textContent).toContain('700,00 ₺');
    expect(screen.getByTestId('hero-chips').textContent).toContain('2.790,00 €');
    expect(screen.getByTestId('hero-chips').textContent).not.toContain('₺');
    expect(screen.getByTestId('hero').textContent).toContain('1.000,00 ₺'); // period income in TRY
  });

  it('one space: its pay period, no currency switcher', () => {
    const { engine } = family();
    setScope({ kind: 'space', spaceId: 'p' });
    dash(engine);
    expect(screen.getByRole('heading', { level: 2, name: 'Personal' })).toBeTruthy();
    expect(screen.getByTestId('period').textContent).toBe('26 Nov – 25 Dec · pay period');
    expect(screen.queryByRole('radiogroup', { name: 'Figures in' })).toBeNull();
    // period 26 Nov – 25 Dec: the October rent is outside
    expect(screen.getByTestId('stat-expense').textContent).toContain('60,00 €');
  });

  it('spaces overview: one row per held space with members and base-currency balance; a row sets the scope', () => {
    const { engine } = family();
    dash(engine);
    const box = screen.getByTestId('spaces');
    const rows = within(box).getAllByRole('button');
    expect(rows.map((r) => r.getAttribute('data-space'))).toEqual(['p', 'sh', 'fx']);
    expect(within(box).queryByText('Admin')).toBeNull();
    expect(rows[1].textContent).toContain('UA');
    expect(rows[1].textContent).toContain('UB');
    expect(rows[1].textContent).toContain('250,00 €');
    fireEvent.click(rows[1]);
    expect(getState().scope).toEqual({ kind: 'space', spaceId: 'sh' });
  });

  it('member, All: only the spaces the member holds', () => {
    const { engine } = family();
    dash(engine, member());
    expect(screen.getByRole('heading', { level: 2, name: 'Shared space' })).toBeTruthy();
    const rows = within(screen.getByTestId('spaces')).getAllByRole('button');
    expect(rows.map((r) => r.getAttribute('data-space'))).toEqual(['sh']);
    expect(screen.queryByText('Personal')).toBeNull();
    expect(screen.queryByText('Car loan')).toBeNull();
    expect(screen.getByTestId('hero-primary').textContent).toContain('250,00 €');
  });

  it('upcoming: overdue badge, Paid for recurring, a link for installments', () => {
    const { engine } = family();
    dash(engine);
    const up = screen.getByTestId('upcoming');
    const overdue = within(up).getByTestId('due-r:p:r1:2026-11');
    expect(within(overdue).getByText('Overdue')).toBeTruthy();
    expect(within(overdue).getByRole('button', { name: 'Paid' })).toBeTruthy();
    const next = within(up).getByTestId('due-r:p:r1:2026-12');
    expect(within(next).queryByText('Overdue')).toBeNull();
    const loan = within(up).getByTestId('due-d:p:d1:2026-12-10');
    expect(within(loan).queryByRole('button', { name: 'Paid' })).toBeNull();
    expect(within(loan).getByRole('link').getAttribute('href')).toBe('#/s/p/debts?id=d1');
  });

  it('Paid records the same event as before, once; the item then disappears', async () => {
    const { engine, calls } = family();
    dash(engine);
    const btn = within(screen.getByTestId('due-r:p:r1:2026-12')).getByRole('button', { name: 'Paid' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].spaceId).toBe('p');
    expect(calls[0].e).toMatchObject({
      op: 'put',
      type: 'tx',
      data: { kind: 'expense', date: '2026-12-01', amount: 90000, currency: 'EUR', categoryId: 'rent', note: 'Rent', recurringId: 'r1', recurringPeriod: '2026-12', enteredBy: 'u1' },
    });
    expect((calls[0].e.data as Record<string, unknown>).debtId).toBeUndefined();
    await waitFor(() => expect(screen.queryByTestId('due-r:p:r1:2026-12')).toBeNull());
  });

  it('Paid on an overdue item uses today; a failure shows an error and can be retried', async () => {
    const { engine, calls, failAttempts } = family();
    failAttempts(1);
    dash(engine);
    const btn = () => within(screen.getByTestId('due-r:p:r1:2026-11')).getByRole('button', { name: 'Paid' });
    fireEvent.click(btn());
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(btn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e.data).toMatchObject({ date: '2026-11-27', recurringId: 'r1', recurringPeriod: '2026-11', note: 'Rent' });
  });

  it('recent transactions: newest first, at most 8, space names only in All', () => {
    const { engine } = family();
    const { unmount } = dash(engine);
    const rows = within(screen.getByTestId('recent')).getAllByTestId(/^recent-/);
    expect(rows).toHaveLength(8);
    expect(rows[0].textContent).toMatch(/Groceries|Market/);
    expect(rows.find((r) => r.getAttribute('data-testid') === 'recent-sal')!.textContent).toContain('Salary');
    expect(rows.find((r) => r.getAttribute('data-testid') === 'recent-sal')!.textContent).toContain('Personal');
    expect(rows.find((r) => r.getAttribute('data-testid') === 'recent-sal')!.textContent).toContain('+3.000,00 €');
    expect(rows.find((r) => r.getAttribute('data-testid') === 'recent-g1')!.textContent).toContain('-60,00 €');
    expect(within(screen.getByTestId('recent')).getByRole('link', { name: 'View all' }).getAttribute('href')).toBe('#/transactions');
    unmount();
    setScope({ kind: 'space', spaceId: 'p' });
    dash(engine);
    const one = within(screen.getByTestId('recent')).getAllByTestId(/^recent-/);
    expect(one).toHaveLength(3);
    expect(one.some((r) => r.textContent!.includes('Personal'))).toBe(false);
  });

  it('chart switcher and expense breakdown', () => {
    const { engine } = family();
    dash(engine);
    const chart = screen.getByTestId('chart');
    expect(within(chart).getByRole('radio', { name: 'This period' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(chart).getByRole('radio', { name: 'This year' }));
    expect(within(chart).getByRole('radio', { name: 'This year' }).getAttribute('aria-checked')).toBe('true');
    expect(within(chart).getAllByRole('row').length).toBe(1 + 11); // header + Jan..Nov
    fireEvent.click(within(chart).getByRole('radio', { name: 'Last 8 weeks' }));
    expect(within(chart).getAllByRole('row').length).toBe(1 + 8);
    expect(screen.getByTestId('breakdown').textContent).toContain('Groceries');
  });

  it('an empty vault renders every card with zeros and empty states', () => {
    const { engine } = fakeEngine({
      adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A })],
      p: [metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 26, members: A })],
    });
    dash(engine, { ...admin(), keyring: { spaceIds: () => ['adm', 'p'] } });
    expect(screen.getByTestId('hero-primary').textContent).toContain('0,00 €');
    for (const k of ['income', 'expense', 'savings', 'loans']) expect(screen.getByTestId(`stat-${k}`).textContent).toContain('0,00 €');
    expect(screen.getByText('Nothing due in the next 30 days.')).toBeTruthy();
    expect(screen.getByText('No transactions yet.')).toBeTruthy();
    expect(screen.getAllByText('No data for this period').length).toBe(2);
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('no spaces at all: still renders without errors', () => {
    const { engine } = fakeEngine({});
    dash(engine, { userId: 'u9', keyring: { spaceIds: () => [] }, keyFile: {} });
    expect(screen.getByTestId('hero-primary').textContent).toContain('0,00 €');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('Add transaction opens the add form; its space picker offers the scope spaces (All: every held space)', () => {
    const { engine } = family();
    const { unmount } = dash(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(location.hash).toBe('#/transactions?add=1');
    expect(screen.queryByRole('dialog', { name: 'Choose a space' })).toBeNull();
    unmount();
    setScope({ kind: 'space', spaceId: 'p' });
    dash(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(location.hash).toBe('#/transactions?add=1');
  });
});

describe('Dashboard: selected range, carry-over and expected left', () => {
  const flow = (k: string) => screen.getByTestId(`flow-${k}`);
  beforeEach(() => {
    location.hash = '#/dashboard';
  });

  it('hero: "Current balance"; chips in order Income, Expenses, From previous period', () => {
    const { engine } = family();
    dash(engine);
    const hero = screen.getByTestId('hero');
    expect(hero.textContent).toContain('Current balance');
    const labels = within(hero).getAllByTestId(/^flow-/).map((f) => f.dataset.testid);
    expect(labels).toEqual(['flow-income', 'flow-expense', 'flow-carry']);
    expect(flow('income').textContent).toContain('Income this period');
    expect(flow('expense').textContent).toContain('Expenses this period');
    expect(flow('carry').textContent).toContain('From previous period');
  });

  it('carry-over: balance at the day before the range start, signed and toned', () => {
    const { engine } = family();
    dash(engine);
    // All, November: only the October rent of the personal space came before
    expect(flow('carry').textContent).toContain('-900,00 €');
    expect(flow('carry').querySelector('.dash-flow-value')!.classList.contains('neg')).toBe(true);
    cleanup();
    setScope({ kind: 'space', spaceId: 'p' });
    dash(engine);
    fireEvent.click(screen.getByLabelText('Next period'));
    // 26 Dec – 25 Jan: 3000 - 60 - 900 before it
    expect(flow('carry').textContent).toContain('+2.040,00 €');
    expect(flow('carry').querySelector('.dash-flow-value')!.classList.contains('pos')).toBe(true);
  });

  it('carry-over zero is neutral; the currency switcher applies to it', () => {
    const { engine } = family();
    dash(engine);
    fireEvent.click(screen.getByRole('radio', { name: 'TRY' }));
    expect(flow('carry').textContent).toContain('0,00 ₺');
    expect(flow('carry').textContent).not.toContain('+');
    const v = flow('carry').querySelector('.dash-flow-value')!;
    expect(v.classList.contains('pos') || v.classList.contains('neg')).toBe(false);
    // expected left follows the switcher too: 700 TRY, nothing due in TRY
    expect(screen.getByTestId('expected-left').textContent).toContain('700,00 ₺');
  });

  it('expected left = current balance minus unpaid fixed payments due this period (no pace extrapolation)', () => {
    const { engine } = fakeEngine({
      q: [
        metaEv({ id: 'q', name: 'Q', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A }),
        eur('in', 'income', '2026-11-01', 200000),
        eur('big', 'expense', '2026-11-02', 150000, { note: 'Big early expense' }),
        put('recurring', 'r', { name: 'Fixed', kind: 'expense', amount: 20000, currency: 'EUR', dayOfMonth: 28, fromPeriod: '2026-11' }),
      ],
    });
    dash(engine, { ...admin(), keyring: { spaceIds: () => ['q'] } });
    expect(screen.getByTestId('hero-primary').textContent).toContain('500,00 €');
    const line = screen.getByTestId('expected-left');
    expect(line.textContent).toContain('Expected left at period end');
    expect(line.textContent).toContain('300,00 €');
    expect(line.querySelector('button')!.getAttribute('aria-label')).toBe('Current balance minus unpaid fixed payments and installments due this period');
  });

  it('expected left below zero is shown in coral', () => {
    const { engine } = fakeEngine({
      q: [
        metaEv({ id: 'q', name: 'Q', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A }),
        eur('in', 'income', '2026-11-01', 10000),
        put('recurring', 'r', { name: 'Fixed', kind: 'expense', amount: 20000, currency: 'EUR', dayOfMonth: 28, fromPeriod: '2026-11' }),
      ],
    });
    dash(engine, { ...admin(), keyring: { spaceIds: () => ['q'] } });
    const v = screen.getByTestId('expected-left').querySelector('strong')!;
    expect(v.textContent).toContain('-100,00 €');
    expect(v.classList.contains('neg')).toBe(true);
  });

  it('a custom range from the URL changes income, expenses and carry-over but not the current balance', () => {
    const { engine } = family();
    location.hash = '#/dashboard?from=2026-10-01&to=2026-10-31';
    dash(engine);
    expect(screen.getByTestId('hero-primary').textContent).toContain('2.790,00 €');
    expect(flow('income').textContent).toContain('0,00 €');
    expect(flow('expense').textContent).toContain('900,00 €');
    expect(flow('carry').textContent).toContain('0,00 €');
    expect(flow('income').textContent).not.toContain('this period');
    expect(screen.getByTestId('stat-expense').textContent).toContain('900,00 €');
    expect(screen.getByTestId('breakdown').textContent).toContain('Rent');
    expect(screen.queryByTestId('expected-left')).toBeNull();
    // back to periods: the current period again
    fireEvent.click(screen.getByRole('button', { name: 'Use periods' }));
    expect(screen.getByTestId('expected-left')).toBeTruthy();
    expect(flow('expense').textContent).toContain('210,00 €');
  });

  it('expected left is hidden for a past period; income and expenses follow the period', () => {
    const { engine } = family();
    dash(engine);
    expect(screen.getByTestId('expected-left').textContent).toContain('1.890,00 €'); // 2790 - rent 900
    fireEvent.click(screen.getByLabelText('Previous period'));
    expect(screen.getByTestId('period').textContent).toBe('October 2026');
    expect(location.hash).toContain('p=-1');
    expect(screen.queryByTestId('expected-left')).toBeNull();
    expect(flow('expense').textContent).toContain('900,00 €');
    expect(flow('carry').textContent).toContain('0,00 €');
    expect(screen.getByTestId('hero-primary').textContent).toContain('2.790,00 €');
  });

  it('custom dates: from after to shows an error and keeps the last valid range', () => {
    const { engine } = family();
    dash(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Custom dates' }));
    fireEvent.input(screen.getByLabelText('From'), { target: { value: '2026-10-01' } });
    expect(location.hash).toContain('from=2026-10-01');
    expect(flow('expense').textContent).toContain('1.110,00 €'); // 900 + 60 + 150
    fireEvent.input(screen.getByLabelText('To'), { target: { value: '2026-09-01' } });
    expect(screen.getByRole('alert').textContent).toContain('on or before');
    expect(flow('expense').textContent).toContain('1.110,00 €');
  });
});

describe('routing and tx filter', () => {
  it('parses the query string of a hash route', () => {
    expect(parseRoute('#/s/s1/tx?category=c1')).toMatchObject({ name: 'tx', params: { spaceId: 's1' }, query: { category: 'c1' } });
    expect(parseRoute('#/s/s1').name).toBe('dashboard');
  });
  it('Transactions starts filtered by the category param', () => {
    const { engine } = setup();
    location.hash = '#/transactions?category=c2';
    render(<Transactions engine={engine} session={session(['s1'])} />);
    expect(screen.getAllByTestId(/^tx-/).length).toBe(1);
  });
});

describe('Categories', () => {
  it('lists history, adds, renames and archives; archived leave the quick add grid', async () => {
    const { engine, calls } = setup();
    const s = session(['s1']);
    const { unmount } = render(<Categories spaceId="s1" engine={engine} session={s} />);
    const row = screen.getByTestId('cat-c1');
    expect(row.textContent).toContain('30,00');

    fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'Gifts' } });
    fireEvent.input(screen.getByLabelText('Icon'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ op: 'put', type: 'category', data: { name: 'Gifts', icon: 'X' } });

    fireEvent.click(within(screen.getByTestId('cat-c2')).getByRole('button', { name: 'Rename' }));
    fireEvent.input(screen.getByLabelText('Name', { selector: 'input[data-edit]' }), { target: { value: 'Transport' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].e).toEqual({ op: 'patch', type: 'category', key: 'c2', data: { name: 'Transport' } });

    fireEvent.click(within(screen.getByTestId('cat-c1')).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(calls.length).toBe(3));
    expect(calls[2].e).toEqual({ op: 'patch', type: 'category', key: 'c1', data: { archived: true } });
    expect(screen.getByTestId('cat-c1').textContent).toContain('30,00'); // history still shown
    unmount();

    render(<TxForm spaceId="s1" engine={engine} session={s} />);
    expect(screen.queryByRole('button', { name: /Food/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Transport/ })).toBeTruthy();
  });
});

describe('Expected-left info', () => {
  it('is a focusable button that toggles a visible explanation', () => {
    const { engine } = family();
    dash(engine);
    const btn = screen.getByRole('button', { name: /Current balance minus unpaid fixed/ });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    const id = btn.getAttribute('aria-controls')!;
    expect(id).toBeTruthy();
    expect(document.getElementById(id)).toBeNull();
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(id)!.textContent).toContain('Current balance minus unpaid fixed payments');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(id)).toBeNull();
  });
});
