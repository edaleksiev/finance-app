// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Dashboard } from '../../src/ui/screens/Dashboard';
import { Categories } from '../../src/ui/screens/Categories';
import { Overview } from '../../src/ui/screens/Overview';
import { QuickAdd } from '../../src/ui/screens/QuickAdd';
import { TxList } from '../../src/ui/screens/TxList';
import { parseRoute } from '../../src/ui/router';
import { resetStoreForTests } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import { fakeEngine, metaEv, put, session } from './fake';

const members = [{ userId: 'u1', displayName: 'User A' }, { userId: 'u2', displayName: 'User B' }];
const tx = (id: string, date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind: 'expense', date, amount, currency: 'USD', enteredBy: 'u1', ...extra });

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

const setup = () =>
  fakeEngine({
    s1: [
      metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
      put('category', 'c1', { name: 'Food', icon: 'F', color: '#ff0000' }),
      put('category', 'c2', { name: 'Fuel', icon: 'G', color: '#00ff00' }),
      put('tx', 'i1', { kind: 'income', date: '2026-11-01', amount: 100000, currency: 'USD', enteredBy: 'u2' }),
      tx('t1', '2026-11-02', 3000, { categoryId: 'c1' }),
      tx('t2', '2026-11-03', 1000, { categoryId: 'c2' }),
      put('recurring', 'r1', { name: 'Rent', kind: 'expense', amount: 5000, currency: 'USD', categoryId: 'c1', dayOfMonth: 5, fromPeriod: '2026-11' }),
      put('recurring', 'r2', { name: 'Loan', kind: 'expense', amount: 2000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-11', debtId: 'd1' }),
      put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 20000, installment: 2000, count: 10, firstDue: '2026-10-20', dueDay: 20 }),
    ],
    s2: [metaEv({ id: 's2', name: 'Space 2', currencies: ['USD', 'EUR'], baseCurrency: 'USD', periodStartDay: 1, members: [members[0]] }), put('tx', 'x1', { kind: 'income', date: '2026-11-01', amount: 7000, currency: 'EUR', enteredBy: 'u1' })],
  });

describe('Dashboard', () => {
  it('shows balance, forecast, top category, contributions and debts', () => {
    const { engine } = setup();
    render(<Dashboard spaceId="s1" engine={engine} session={session(['s1', 's2'])} />);
    // now 96000 - pending 7000 - 400/day * 20 days = 81000
    expect(screen.getByText('810,00 USD')).toBeTruthy();
    expect(screen.getByText('Expected left at period end')).toBeTruthy();
    const bars = screen.getAllByRole('img');
    expect(bars[0].getAttribute('aria-label')).toContain('Food');
    expect(within(screen.getByRole('link', { name: /Food/ })).getByText('Food', { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Food/ }).getAttribute('href')).toBe('#/s/s1/tx?category=c1');
    expect(screen.getByText('User B')).toBeTruthy();
    expect(screen.getByText(/Debt 1/)).toBeTruthy();
    expect(screen.getByText(/10 left/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Currency' })).toBeNull();
  });

  it('the header has a Lock button', () => {
    const { engine } = setup();
    render(<Dashboard spaceId="s1" engine={engine} session={session(['s1', 's2'])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(location.hash).toBe('#/lock');
  });

  it('no forecast for a past period', () => {
    const { engine } = setup();
    render(<Dashboard spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByLabelText('Previous period'));
    expect(screen.queryByText('Expected left at period end')).toBeNull();
  });

  it('links to the currency screen with more than one currency', () => {
    const { engine } = setup();
    render(<Dashboard spaceId="s2" engine={engine} session={session(['s1', 's2'])} />);
    expect(screen.getByRole('link', { name: 'Currency' }).getAttribute('href')).toBe('#/s/s2/currency');
  });

  it('Paid records the right event once, then the item disappears', async () => {
    const { engine, calls } = setup();
    render(<Dashboard spaceId="s1" engine={engine} session={session(['s1'])} />);
    const row = screen.getByTestId('pending-r2');
    const btn = within(row).getByRole('button', { name: 'Paid' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].spaceId).toBe('s1');
    expect(calls[0].e).toMatchObject({
      op: 'put',
      type: 'tx',
      data: { kind: 'expense', date: '2026-11-20', amount: 2000, currency: 'USD', debtId: 'd1', note: 'Loan', recurringId: 'r2', recurringPeriod: '2026-11', enteredBy: 'u1' },
    });
    await waitFor(() => expect(screen.queryByTestId('pending-r2')).toBeNull());
  });

  it('Paid uses today when the due date has passed; failure shows an error and can retry', async () => {
    const { engine, calls, failAttempts } = setup();
    failAttempts(1);
    render(<Dashboard spaceId="s1" engine={engine} session={session(['s1'])} />);
    const btn = () => within(screen.getByTestId('pending-r1')).getByRole('button', { name: 'Paid' });
    fireEvent.click(btn());
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(btn());
    await waitFor(() => expect(calls.length).toBe(1));
    expect((calls[0].e.data as Record<string, unknown>).date).toBe('2026-11-10');
    expect((calls[0].e.data as Record<string, unknown>).categoryId).toBe('c1');
    expect((calls[0].e.data as Record<string, unknown>).debtId).toBeUndefined();
  });
});

describe('routing and tx filter', () => {
  it('parses the query string of a hash route', () => {
    expect(parseRoute('#/s/s1/tx?category=c1')).toMatchObject({ name: 'tx', params: { spaceId: 's1' }, query: { category: 'c1' } });
    expect(parseRoute('#/s/s1').name).toBe('dashboard');
  });
  it('TxList starts filtered by the category param', () => {
    const { engine } = setup();
    render(<TxList spaceId="s1" engine={engine} session={session(['s1'])} initialCategory="c2" />);
    expect(screen.getAllByTestId(/^tx-/).length).toBe(1);
  });
});

describe('Overview', () => {
  it('redirects members to their first space', async () => {
    const { engine } = setup();
    const member = { userId: 'u2', keyring: { spaceIds: () => ['s1', 's2'] }, keyFile: {} };
    render(<Overview engine={engine} session={member} />);
    await waitFor(() => expect(location.hash).toBe('#/s/s1'));
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });

  it('shows one card per space and total remaining debt for the admin', () => {
    const { engine } = setup();
    render(<Overview engine={engine} session={session(['adm', 's1', 's2'])} />);
    expect(screen.getByRole('heading', { name: 'Space 1' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Space 2' })).toBeTruthy();
    expect(screen.getByTestId('ov-s1').textContent).toContain('960,00 USD');
    expect(screen.getByTestId('ov-s1').textContent).toContain('40,00 USD');
    expect(screen.getByTestId('ov-s2').textContent).toContain('70,00 €');
    expect(screen.getByTestId('ov-debt').textContent).toContain('200,00 USD');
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

    render(<QuickAdd spaceId="s1" engine={engine} session={s} />);
    expect(screen.queryByRole('button', { name: /Food/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Transport/ })).toBeTruthy();
  });
});
