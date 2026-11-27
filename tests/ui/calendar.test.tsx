// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Calendar, resetCalViewForTests } from '../../src/ui/screens/Calendar';
import { chooseMode, deviceCache, resetStoreForTests, setScope } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import type { ScreenSession } from '../../src/ui/ctx';
import { fakeEngine, metaEv, put } from './fake';

const A = [{ userId: 'u1', displayName: 'User A' }];
const eur = (id: string, kind: 'income' | 'expense', date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind, date, amount, currency: 'EUR', enteredBy: 'u1', ...extra });

/** Personal space with pay periods from the 26th; a two-currency space. */
const data = () =>
  fakeEngine({
    adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A })],
    p: [
      metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 26, members: A }),
      put('category', 'food', { name: 'Groceries', icon: 'G', color: '#4caf50' }),
      eur('e25', 'expense', '2026-11-25', 5000, { categoryId: 'food', note: 'Shop A' }),
      eur('e26', 'expense', '2026-11-26', 7000, { categoryId: 'food', note: 'Shop B' }),
      eur('sal', 'income', '2026-11-26', 300000, { note: 'Salary' }),
      // due on the 3rd: 3 Oct is older than 30 days (hidden), 3 Nov is overdue, 3 Dec is due
      put('recurring', 'r1', { name: 'Rent', kind: 'expense', amount: 90000, currency: 'EUR', dayOfMonth: 3, fromPeriod: '2026-10' }),
      put('debt', 'd1', { name: 'Car loan', currency: 'EUR', total: 600000, installment: 50000, count: 12, firstDue: '2026-12-10', dueDay: 10 }),
    ],
    fx: [
      metaEv({ id: 'fx', name: 'Second currency', currencies: ['EUR', 'TRY'], baseCurrency: 'EUR', periodStartDay: 26, members: A }),
      put('tx', 'ty', { kind: 'expense', date: '2026-11-26', amount: 30000, currency: 'TRY', enteredBy: 'u1', note: 'Market' }),
    ],
  });
const admin = (): ScreenSession => ({ userId: 'u1', displayName: 'User A', keyring: { spaceIds: () => ['adm', 'p', 'fx'] }, keyFile: { adminSpaceId: 'adm' } });

const show = (hash: string, engine = data().engine, s: ScreenSession = admin()) => {
  location.hash = hash;
  return render(<Calendar engine={engine} session={s} />);
};
const cell = (day: string) => document.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)!;
/** hashchange fires asynchronously in jsdom */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  setLang('en');
  resetStoreForTests();
  resetCalViewForTests();
  location.hash = '';
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Calendar', () => {
  it('month view: weeks start on Monday; the current month and today', () => {
    show('#/calendar');
    expect(screen.getByTestId('cal-label').textContent).toBe('November 2026');
    const heads = screen.getAllByTestId('cal-weekday').map((h) => h.textContent);
    expect(heads).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    const days = [...document.querySelectorAll('[data-day]')].map((e) => e.getAttribute('data-day'));
    expect(days[0]).toBe('2026-10-26');
    expect(days[days.length - 1]).toBe('2026-12-06');
    expect(cell('2026-11-27').getAttribute('aria-current')).toBe('date');
  });

  it('an expense on the 25th and one on the 26th land on their own days (pay period from the 26th)', () => {
    show('#/calendar');
    expect(cell('2026-11-25').textContent).toContain('-50 €');
    expect(cell('2026-11-25').textContent).not.toContain('-70');
    // the 26th: salary and an expense in EUR, an expense in TRY — per currency, never summed
    expect(cell('2026-11-26').textContent).toContain('+2.930 €');
    expect(cell('2026-11-26').textContent).toContain('-300 ₺');
    expect(cell('2026-11-25').getAttribute('aria-label')).toBe('25 November 2026, 1 transaction');
    expect(cell('2026-11-26').getAttribute('aria-label')).toBe('26 November 2026, 3 transactions');
  });

  it('recurring due on 3 December shows as due; 3 November as overdue; older unpaid items are not shown', async () => {
    show('#/calendar?date=2026-12-01');
    expect(screen.getByTestId('cal-label').textContent).toBe('December 2026');
    const d3 = cell('2026-12-03');
    expect(within(d3).getByText('Rent').closest('.cal-chip')!.classList.contains('late')).toBe(false);
    expect(d3.getAttribute('aria-label')).toBe('3 December 2026, 1 due');
    cleanup();
    show('#/calendar?date=2026-11-01');
    expect(within(cell('2026-11-03')).getByText('Rent').closest('.cal-chip')!.classList.contains('late')).toBe(true);
    cleanup();
    show('#/calendar?date=2026-10-01');
    expect(within(cell('2026-10-03')).queryByText('Rent')).toBeNull();
  });

  it('selecting a day lists its items and links to add / show on that day', async () => {
    show('#/calendar');
    fireEvent.click(cell('2026-11-26'));
    await settle();
    expect(location.hash).toContain('day=2026-11-26');
    const panel = screen.getByTestId('cal-panel');
    expect(within(panel).getByRole('heading', { level: 2 }).textContent).toContain('26 November 2026');
    expect(within(panel).getByText('Shop B')).toBeTruthy();
    expect(within(panel).getByText('Salary')).toBeTruthy();
    expect(within(panel).getByText('Market')).toBeTruthy();
    expect(within(panel).queryByText('Shop A')).toBeNull();
    // All scope: the space is named
    expect(within(panel).getAllByText('Second currency').length).toBeGreaterThan(0);
    expect(within(panel).getByRole('link', { name: 'Add on this day' }).getAttribute('href')).toBe('#/transactions?add=1&date=2026-11-26');
    expect(within(panel).getByRole('link', { name: 'Show in transactions' }).getAttribute('href')).toBe('#/transactions?date=2026-11-26');
  });

  it('due items in the panel: Paid for recurring (overdue: today), View loan for installments', async () => {
    const { engine, calls } = data();
    show('#/calendar?day=2026-11-03', engine);
    const panel = screen.getByTestId('cal-panel');
    expect(within(panel).getByText('Overdue')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Paid' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].spaceId).toBe('p');
    expect(calls[0].e.data).toMatchObject({ kind: 'expense', date: '2026-11-27', amount: 90000, recurringId: 'r1', recurringPeriod: '2026-11', enteredBy: 'u1', note: 'Rent' });
    await waitFor(() => expect(within(screen.getByTestId('cal-panel')).queryByText('Rent')).toBeNull());
    cleanup();
    show('#/calendar?day=2026-12-10', engine);
    const loan = within(screen.getByTestId('cal-panel')).getByRole('link', { name: 'View loan' });
    expect(loan.getAttribute('href')).toContain('debts?id=d1');
  });

  it('arrow keys move the selection in month view', async () => {
    show('#/calendar?day=2026-11-27');
    fireEvent.keyDown(cell('2026-11-27'), { key: 'ArrowRight' });
    await settle();
    expect(location.hash).toContain('day=2026-11-28');
    fireEvent.keyDown(cell('2026-11-28'), { key: 'ArrowDown' });
    await settle();
    expect(location.hash).toContain('day=2026-12-05');
    // leaving the month moves the month
    expect(screen.getByTestId('cal-label').textContent).toBe('December 2026');
    expect(document.activeElement).toBe(cell('2026-12-05'));
  });

  it('prev / next / today', async () => {
    show('#/calendar');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await settle();
    expect(screen.getByTestId('cal-label').textContent).toBe('December 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await settle();
    expect(screen.getByTestId('cal-label').textContent).toBe('November 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await settle();
    expect(screen.getByTestId('cal-label').textContent).toBe('October 2026');
  });

  it('week view: Monday to Sunday of the week; day view: one day', async () => {
    show('#/calendar?view=week');
    const days = [...document.querySelectorAll('[data-day]')].map((e) => e.getAttribute('data-day'));
    expect(days).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
    expect(cell('2026-11-26').textContent).toContain('Shop B');
    cleanup();
    show('#/calendar?view=day&date=2026-11-25');
    expect(screen.getByTestId('cal-label').textContent).toContain('25 November 2026');
    expect(within(screen.getByTestId('cal-panel')).getByText('Shop A')).toBeTruthy();
    expect(screen.queryByText('Shop B')).toBeNull();
  });

  it('one space: only its items, no space names', () => {
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/calendar?day=2026-11-26');
    expect(cell('2026-11-26').textContent).not.toContain('₺');
    expect(within(screen.getByTestId('cal-panel')).queryByText('Personal')).toBeNull();
  });

  it('a brand-new vault renders without errors or NaN', () => {
    const { engine } = fakeEngine({ p: [metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A })] });
    show('#/calendar', engine, { userId: 'u1', keyring: { spaceIds: () => ['p'] }, keyFile: {} });
    expect(document.body.textContent).not.toContain('NaN');
    expect(screen.getByTestId('cal-panel').textContent).toContain('Nothing on this day');
  });

  it('Turkish month and weekday names', () => {
    setLang('tr');
    show('#/calendar');
    expect(screen.getByTestId('cal-label').textContent).toBe('Kasım 2026');
    expect(screen.getAllByTestId('cal-weekday')[0].textContent).toBe('Pzt');
  });

  it('view preference: ui:calView on a trusted device', async () => {
    chooseMode('trusted');
    show('#/calendar');
    fireEvent.click(screen.getByRole('radio', { name: 'Week' }));
    await settle();
    await waitFor(async () => expect(await deviceCache()!.get('ui:calView')).toBe('week'));
    cleanup();
    resetCalViewForTests();
    show('#/calendar');
    await waitFor(() => expect(document.querySelectorAll('[data-day]').length).toBe(7));
  });

  it('view preference: memory only, no storage, on a shared computer', async () => {
    chooseMode('ephemeral');
    const open = vi.spyOn(indexedDB, 'open');
    show('#/calendar');
    fireEvent.click(screen.getByRole('radio', { name: 'Week' }));
    await settle();
    cleanup();
    show('#/calendar');
    expect(document.querySelectorAll('[data-day]').length).toBe(7);
    expect(open).not.toHaveBeenCalled();
  });
  it('small nets keep their cents; an exact zero net is not shown', () => {
    const { engine } = fakeEngine({
      p: [
        metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A }),
        eur('small', 'income', '2026-11-10', 40),
        eur('in', 'income', '2026-11-11', 5000),
        eur('out', 'expense', '2026-11-11', 5000),
      ],
    });
    show('#/calendar?day=2026-11-11', engine, { userId: 'u1', keyring: { spaceIds: () => ['p'] }, keyFile: {} });
    expect(cell('2026-11-10').textContent).toContain('+0,40 €');
    expect(cell('2026-11-11').querySelector('.cal-net')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Day total' })).toBeNull();
  });

  it('day total is a labelled group; legends match what the view shows', async () => {
    show('#/calendar?day=2026-11-26');
    const total = screen.getByRole('group', { name: 'Day total' });
    expect(total.textContent).toContain('+2.930,00 €');
    // month: dots legend (phone) and cell legend (wider screens), CSS shows one
    expect(screen.getByTestId('cal-legend-dots')).toBeTruthy();
    expect(screen.getByTestId('cal-legend-cells')).toBeTruthy();
    cleanup();
    show('#/calendar?view=week');
    expect(screen.queryByTestId('cal-legend-dots')).toBeNull();
    expect(screen.getByTestId('cal-legend-cells')).toBeTruthy();
  });

  it('access: the admin space and spaces the user does not hold never appear', () => {
    const seed = () =>
      fakeEngine({
        adm: [
          metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A }),
          eur('a1', 'expense', '2026-11-26', 1100, { note: 'Admin item' }),
        ],
        p: [
          metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A }),
          eur('p1', 'expense', '2026-11-26', 2200, { note: 'Personal item' }),
          put('recurring', 'pr', { name: 'Personal bill', kind: 'expense', amount: 1000, currency: 'EUR', dayOfMonth: 28, fromPeriod: '2026-11' }),
        ],
        sh: [
          metaEv({ id: 'sh', name: 'Shared space', kind: 'shared', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A }),
          eur('s1', 'expense', '2026-11-26', 3300, { note: 'Shared item' }),
        ],
      });
    const memberS: ScreenSession = { userId: 'u2', keyring: { spaceIds: () => ['sh'] }, keyFile: {} };
    // a hand-picked scope of a space the member does not hold falls back to the member's own spaces
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/calendar?day=2026-11-26', seed().engine, memberS);
    expect(document.body.textContent).toContain('Shared item');
    for (const x of ['Personal item', 'Personal bill', 'Admin item', '-11 €', '-22 €']) expect(document.body.textContent).not.toContain(x);
    cleanup();
    show('#/calendar?view=week&day=2026-11-28', seed().engine, memberS);
    expect(document.body.textContent).not.toContain('Personal bill');
    cleanup();
    setScope({ kind: 'all' });
    const adminS: ScreenSession = { userId: 'u1', keyring: { spaceIds: () => ['adm', 'p', 'sh'] }, keyFile: { adminSpaceId: 'adm' } };
    show('#/calendar?day=2026-11-26', seed().engine, adminS);
    expect(document.body.textContent).toContain('Personal item');
    expect(document.body.textContent).toContain('Shared item');
    expect(document.body.textContent).not.toContain('Admin item');
    expect(cell('2026-11-26').textContent).toContain('-55 €');
  });
});
