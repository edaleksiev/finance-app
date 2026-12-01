// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Debts } from '../../src/ui/screens/Debts';
import { Dashboard } from '../../src/ui/screens/Dashboard';
import { pendingRecurring } from '../../src/domain/recurring';
import { periodOf } from '../../src/core/period';
import { Recurring } from '../../src/ui/screens/Recurring';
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
const base = () => [
  metaEv({ id: 's1', name: 'Space 1', currencies: ['USD', 'EUR'], baseCurrency: 'USD', periodStartDay: 1, members }),
  put('category', 'c1', { name: 'Loans & Installments', icon: 'L', color: '#111111' }),
  put('category', 'c2', { name: 'Food', icon: 'F', color: '#222222' }),
];
const type = (label: string | RegExp, v: string) => fireEvent.input(screen.getByLabelText(label), { target: { value: v } });

function fillDebt(paid: string) {
  type('Name', 'Debt 1');
  type('Total amount', '1000');
  type('Installment amount', '100,50');
  type('Number of installments', '10');
  type('First due date', '2026-09-20');
  if (paid) type('Already paid N installments', paid);
}

describe('Debts', () => {
  it('creates a debt with 3 backfilled payments and a linked recurring item', async () => {
    const { engine, calls } = fakeEngine({ s1: base() });
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    fillDebt('3');
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    await waitFor(() => expect(calls.length).toBe(5));
    const [d, r, ...txs] = calls.map((c) => c.e);
    expect(d).toMatchObject({ op: 'put', type: 'debt', data: { name: 'Debt 1', currency: 'USD', total: 100000, installment: 10050, count: 10, firstDue: '2026-09-20', dueDay: 20 } });
    expect(r).toMatchObject({
      op: 'put',
      type: 'recurring',
      data: { name: 'Debt 1', kind: 'expense', amount: 10050, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2027-06', debtId: d.key, categoryId: 'c1' },
    });
    expect(txs.length).toBe(3);
    for (const x of txs) expect(x).toMatchObject({ op: 'put', type: 'tx', data: { kind: 'expense', debtId: d.key, amount: 10050, currency: 'USD', enteredBy: 'u1' } });
    expect(txs.map((x) => (x.data as { date: string }).date)).toEqual(['2026-09-20', '2026-10-20', '2026-11-20']);
    expect(txs.map((x) => (x.data as { note?: string }).note)).toEqual(['Earlier payment', 'Earlier payment', 'Earlier payment']);
    // the list now shows the new debt with progress
    expect(await screen.findByText('3 of 10 paid, 7 left')).toBeTruthy();
  });

  it('echoes how the total and installment are read', () => {
    const { engine } = fakeEngine({ s1: base() });
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    type('Total amount', '2500');
    type('Installment amount', '100,5');
    expect(screen.getByText('Reads as 2.500,00 USD')).toBeTruthy();
    expect(screen.getByText('Reads as 100,50 USD')).toBeTruthy();
  });

  it('without the monthly-fixed checkbox only the debt and payments are written', async () => {
    const { engine, calls } = fakeEngine({ s1: base() });
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    fillDebt('3');
    fireEvent.click(screen.getByLabelText('Add to monthly fixed payments'));
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    await waitFor(() => expect(calls.length).toBe(4));
    expect(calls.filter((c) => c.e.type === 'debt').length).toBe(1);
    expect(calls.filter((c) => c.e.type === 'tx').length).toBe(3);
    expect(calls.some((c) => c.e.type === 'recurring')).toBe(false);
  });

  it('rejects invalid input and writes nothing; a failed save retries without duplicates', async () => {
    const { engine, calls, failAttempts } = fakeEngine({ s1: base() });
    failAttempts(2);
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(calls.length).toBe(0);
    fillDebt('2');
    type('Number of installments', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    expect(calls.length).toBe(0);
    type('Number of installments', '10');
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    await waitFor(() => expect(screen.getAllByRole('alert').some((a) => a.textContent === 'Could not save')).toBe(true));
    expect(calls.length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    await waitFor(() => expect(calls.length).toBe(4)); // debt + recurring + 2 payments, debt not repeated
    expect(calls.filter((c) => c.e.type === 'debt').length).toBe(1);
  });

  const seed = () =>
    fakeEngine({
      s1: [
        ...base(),
        put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 40000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20 }),
        put('tx', 'p1', { kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', enteredBy: 'u1', debtId: 'd1' }),
      ],
    });

  it('list shows progress, remaining, next due, estimated end and an overdue badge', () => {
    const { engine } = seed();
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    const li = screen.getByTestId('debt-d1');
    expect(within(li).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('10000');
    expect(within(li).getByText('1 of 4 paid, 3 left')).toBeTruthy();
    expect(within(li).getByText('Remaining: 300,00 USD')).toBeTruthy();
    expect(within(li).getByText('Next due: 2026-10-20')).toBeTruthy();
    expect(within(li).getByText('Estimated end: 2027-01-20')).toBeTruthy();
    expect(within(li).getByText('Overdue: 1')).toBeTruthy();
  });

  it('detail: add past payment, delete with confirmation, close debt', async () => {
    const { engine, calls } = seed();
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
    expect(screen.getByTestId('pay-p1').textContent).toContain('2026-09-20');
    type('Payment date', '2026-10-20');
    type('Payment amount', '100');
    fireEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ op: 'put', type: 'tx', data: { kind: 'expense', date: '2026-10-20', amount: 10000, debtId: 'd1', currency: 'USD' } });
    expect(await screen.findByText('2 of 4 paid, 2 left')).toBeTruthy();

    fireEvent.click(within(screen.getByTestId('pay-p1')).getByRole('button', { name: 'Delete' }));
    expect(calls.length).toBe(1); // needs confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(screen.queryByTestId('pay-p1')).toBeNull());
    expect(calls[1].e).toMatchObject({ op: 'del', type: 'tx', key: 'p1' });

    fireEvent.click(screen.getByRole('button', { name: 'Close debt' }));
    await waitFor(() => expect(calls[2].e).toMatchObject({ op: 'patch', type: 'debt', key: 'd1', data: { closed: true } }));
  });

  it('detail rejects a bad date or amount', () => {
    const { engine, calls } = seed();
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
    type('Payment date', '2026-02-31');
    fireEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    expect(calls.length).toBe(0);
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('linked recurring items', () => {
  const linked = (extra: ReturnType<typeof put>[] = []) =>
    fakeEngine({
      s1: [
        ...base(),
        put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 40000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20 }),
        put('recurring', 'r1', { name: 'Debt 1', kind: 'expense', amount: 10000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2026-12', debtId: 'd1' }),
        ...extra,
      ],
    });

  it('closing a debt removes its rows from the dashboard', async () => {
    const { engine, calls } = linked();
    const ctx = { engine, session: session(['s1']) };
    const d = render(<Dashboard {...ctx} />);
    expect(screen.getAllByTestId(/^due-d:s1:d1:/).length).toBeGreaterThan(0);
    d.unmount();
    render(<Debts spaceId="s1" {...ctx} debtId="d1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Close debt' }));
    await waitFor(() => expect(calls.length).toBe(1));
    cleanup();
    render(<Dashboard {...ctx} />);
    expect(screen.queryAllByTestId(/^due-d:s1:d1:/)).toHaveLength(0);
    expect(screen.queryAllByTestId(/^due-r:s1:r1:/)).toHaveLength(0);
  });

  it('a past payment is linked to the open recurring item of its period, once', async () => {
    const { engine, calls } = linked();
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
    type('Payment date', '2026-11-20');
    fireEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e.data).toMatchObject({ debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-11' });
    // the period is now paid: a second payment in it is not linked again, and the dashboard has no Paid row
    type('Payment date', '2026-11-21');
    fireEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect((calls[1].e.data as Record<string, unknown>).recurringId).toBeUndefined();
    cleanup();
    render(<Dashboard engine={engine} session={session(['s1'])} />);
    expect(screen.queryAllByTestId(/^due-r:s1:r1:/)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Paid' })).toBeNull();
  });

  it('a payment outside the template periods is not linked', async () => {
    const { engine, calls } = linked();
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
    type('Payment date', '2026-05-20');
    fireEvent.click(screen.getByRole('button', { name: 'Add payment' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect((calls[0].e.data as Record<string, unknown>).recurringId).toBeUndefined();
  });

  it('backfilled payments are linked and their periods are not pending (start day 26, year rollover)', async () => {
    const { engine, calls } = fakeEngine({
      s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 26, members })],
    });
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    type('Name', 'Debt 1');
    type('Total amount', '400');
    type('Installment amount', '100');
    type('Number of installments', '4');
    type('First due date', '2026-11-27');
    type('Already paid N installments', '3');
    fireEvent.click(screen.getByRole('button', { name: 'Create debt' }));
    await waitFor(() => expect(calls.length).toBe(5));
    const rec = calls[1].e;
    expect(rec.data).toMatchObject({ dayOfMonth: 27, fromPeriod: '2026-12', toPeriod: '2027-03' });
    const txs = calls.slice(2).map((c) => c.e.data as Record<string, unknown>);
    expect(txs.map((x) => [x.date, x.recurringPeriod])).toEqual([['2026-11-27', '2026-12'], ['2026-12-27', '2027-01'], ['2027-01-27', '2027-02']]);
    for (const x of txs) expect(x.recurringId).toBe(rec.key);
    const st = engine.state('s1');
    for (const k of ['2026-12', '2027-01', '2027-02']) {
      const r = pendingRecurring(st, periodOf(`${k}-10`, 26)).filter((x) => !x.paid);
      expect(r).toEqual([]);
    }
    expect(pendingRecurring(st, periodOf('2027-03-10', 26)).filter((x) => !x.paid).length).toBe(1);
  });

  it('due day follows the first due date until edited', () => {
    const { engine } = fakeEngine({ s1: base() });
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    type('First due date', '2026-09-17');
    expect((screen.getByLabelText('Due day of month') as HTMLInputElement).value).toBe('17');
    type('Due day of month', '5');
    type('First due date', '2026-09-20');
    expect((screen.getByLabelText('Due day of month') as HTMLInputElement).value).toBe('5');
  });
});

describe('Recurring', () => {
  it('creates, edits and deletes (with confirmation) a fixed item', async () => {
    const { engine, calls } = fakeEngine({ s1: base() });
    render(<Recurring spaceId="s1" engine={engine} session={session(['s1'])} />);
    type('Name', 'Rent');
    type('Amount', '500');
    type('Day of month', '5');
    type('From period (YYYY-MM)', '2026-11');
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'c2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ op: 'put', type: 'recurring', data: { name: 'Rent', kind: 'expense', amount: 50000, currency: 'USD', dayOfMonth: 5, fromPeriod: '2026-11', categoryId: 'c2' } });
    const id = calls[0].e.key;
    const row = await screen.findByTestId(`rec-${id}`);

    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    type('Amount', '600');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].e).toMatchObject({ key: id, data: { amount: 60000 } });

    fireEvent.click(within(screen.getByTestId(`rec-${id}`)).getByRole('button', { name: 'Delete' }));
    expect(calls.length).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls[2].e).toMatchObject({ op: 'del', type: 'recurring', key: id }));
  });

  it('an income item offers no category and is saved without one', async () => {
    const { engine, calls } = fakeEngine({ s1: base() });
    render(<Recurring spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect(screen.queryByLabelText('Category')).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'income' } });
    expect(screen.queryByLabelText('Category')).toBeNull();
    type('Name', 'Pay');
    type('Amount', '500');
    type('Day of month', '5');
    type('From period (YYYY-MM)', '2026-11');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ type: 'recurring', data: { kind: 'income' } });
    expect((calls[0].e as { data: Record<string, unknown> }).data).not.toHaveProperty('categoryId');
  });

  it('a category picked for an expense is dropped when the item becomes an income', async () => {
    const { engine, calls } = fakeEngine({ s1: base() });
    render(<Recurring spaceId="s1" engine={engine} session={session(['s1'])} />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'c2' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'income' } });
    type('Name', 'Pay');
    type('Amount', '5');
    type('From period (YYYY-MM)', '2026-11');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect((calls[0].e as { data: Record<string, unknown> }).data).not.toHaveProperty('categoryId');
  });

  it('lists ended items separately and rejects bad periods', () => {
    const { engine, calls } = fakeEngine({
      s1: [...base(), put('recurring', 'r1', { name: 'Old', kind: 'expense', amount: 1000, currency: 'USD', dayOfMonth: 1, fromPeriod: '2026-01', toPeriod: '2026-03' })],
    });
    render(<Recurring spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect(screen.getByRole('heading', { name: 'Ended' })).toBeTruthy();
    type('Name', 'X');
    type('Amount', '5');
    type('To period (YYYY-MM, optional)', '2020-01');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls.length).toBe(0);
  });

  describe('link existing payments', () => {
    const linkSeed = () =>
      fakeEngine({
        s1: [
          ...base(),
          put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 40000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20 }),
          put('recurring', 'r1', { name: 'Debt 1', kind: 'expense', amount: 10000, currency: 'USD', dayOfMonth: 20, fromPeriod: '2026-09', toPeriod: '2026-12', debtId: 'd1' }),
          put('tx', 'p1', { kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', enteredBy: 'u1', debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-09', categoryId: 'c1' }),
          put('tx', 'a', { kind: 'expense', date: '2026-10-21', amount: 10000, currency: 'USD', enteredBy: 'u1', note: 'Bank transfer' }),
          put('tx', 'b', { kind: 'expense', date: '2026-11-02', amount: 5000, currency: 'USD', enteredBy: 'u1', note: 'Groceries', categoryId: 'c2' }),
          put('tx', 'c', { kind: 'expense', date: '2026-11-03', amount: 7000, currency: 'USD', enteredBy: 'u1', note: 'Fuel' }),
          put('tx', 'eur', { kind: 'expense', date: '2026-11-03', amount: 10000, currency: 'EUR', enteredBy: 'u1', note: 'Other currency' }),
          put('tx', 'inc', { kind: 'income', date: '2026-11-03', amount: 10000, currency: 'USD', enteredBy: 'u1', note: 'Salary' }),
          put('debt', 'd2', { name: 'Debt 2', currency: 'USD', total: 1000, installment: 100, count: 10, firstDue: '2026-09-20', dueDay: 20 }),
          put('tx', 'other', { kind: 'expense', date: '2026-11-04', amount: 100, currency: 'USD', enteredBy: 'u1', note: 'Linked elsewhere', debtId: 'd2' }),
        ],
      });
    const openPicker = () => {
      render(<Debts spaceId="s1" engine={linkSeed().engine} session={session(['s1'])} debtId="d1" />);
    };

    it('lists only unlinked expenses of the loan currency, installment amount first', () => {
      openPicker();
      fireEvent.click(screen.getByRole('button', { name: 'Link existing payments' }));
      const dlg = screen.getByRole('dialog', { name: 'Link existing payments' });
      const order = within(dlg).getAllByTestId(/^link-/).map((e) => e.getAttribute('data-testid'));
      expect(order).toEqual(['link-a', 'link-c', 'link-b']);
      expect(within(dlg).queryByText('Other currency')).toBeNull();
      expect(within(dlg).queryByText('Salary')).toBeNull();
      expect(within(dlg).queryByText('Linked elsewhere')).toBeNull();
    });

    it('searches note and category, and bounds the date filter to 2000-2100', () => {
      openPicker();
      fireEvent.click(screen.getByRole('button', { name: 'Link existing payments' }));
      const dlg = screen.getByRole('dialog');
      fireEvent.input(within(dlg).getByLabelText('Search note or category'), { target: { value: 'food' } });
      expect(within(dlg).getAllByTestId(/^link-/).length).toBe(1);
      fireEvent.input(within(dlg).getByLabelText('Search note or category'), { target: { value: '' } });
      for (const v of ['0002-03-15', '0202-03-15', '2202-03-15']) {
        fireEvent.input(within(dlg).getByLabelText('From date'), { target: { value: v } });
        expect(within(dlg).getAllByTestId(/^link-/).length).toBe(3); // still a draft: nothing filtered
      }
      fireEvent.input(within(dlg).getByLabelText('From date'), { target: { value: '2026-11-03' } });
      expect(within(dlg).getAllByTestId(/^link-/).length).toBe(1);
    });

    it('links the checked rows with debtId and the recurring link, counts them at once, and closes', async () => {
      const { engine, calls } = linkSeed();
      render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Link existing payments' }));
      const dlg = screen.getByRole('dialog');
      expect((within(dlg).getByRole('button', { name: 'Link 0 payments' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(within(dlg).getByRole('checkbox', { name: /Bank transfer/ }));
      fireEvent.click(within(dlg).getByRole('button', { name: 'Link 1 payment' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls).toHaveLength(1);
      expect(calls[0].e).toEqual({ op: 'patch', type: 'tx', key: 'a', data: { debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-10' } });
      expect(await screen.findByText('2 of 4 paid, 2 left')).toBeTruthy();
      expect(screen.getByTestId('pay-a')).toBeTruthy();
    });

    it('two payments of one period: only the first settles the recurring period', async () => {
      const { engine, calls } = linkSeed();
      render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Link existing payments' }));
      const dlg = screen.getByRole('dialog');
      fireEvent.click(within(dlg).getByRole('checkbox', { name: /Groceries/ }));
      fireEvent.click(within(dlg).getByRole('checkbox', { name: /Fuel/ }));
      fireEvent.click(within(dlg).getByRole('button', { name: 'Link 2 payments' }));
      await waitFor(() => expect(calls).toHaveLength(2));
      const withRec = calls.filter((x) => 'recurringId' in (x.e.data as object));
      expect(withRec).toHaveLength(1);
      expect(withRec[0].e.data).toMatchObject({ debtId: 'd1', recurringId: 'r1', recurringPeriod: '2026-11' });
    });

    it('a failure stops, shows the error and keeps the rest checked; retry finishes', async () => {
      const { engine, calls, failAttempts } = linkSeed();
      failAttempts(2);
      render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Link existing payments' }));
      const dlg = screen.getByRole('dialog');
      for (const n of [/Bank transfer/, /Groceries/, /Fuel/]) fireEvent.click(within(dlg).getByRole('checkbox', { name: n }));
      fireEvent.click(within(dlg).getByRole('button', { name: 'Link 3 payments' }));
      expect((await within(dlg).findByRole('alert')).textContent).toContain('Linked 1 of 3');
      expect(calls).toHaveLength(1);
      expect((within(dlg).getByRole('checkbox', { name: /Groceries/ }) as HTMLInputElement).checked).toBe(true);
      expect(within(dlg).queryByRole('checkbox', { name: /Bank transfer/ })).toBeNull();
      fireEvent.click(within(dlg).getByRole('button', { name: 'Link 2 payments' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls.map((x) => x.e.key)).toEqual(['a', 'b', 'c']);
      expect(new Set(calls.map((x) => x.e.key)).size).toBe(3);
    });

    it('warns (without blocking) when more are checked than installments are left', () => {
      const { engine } = fakeEngine({
        s1: [
          ...base(),
          put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 10000, installment: 10000, count: 1, firstDue: '2026-09-20', dueDay: 20 }),
          put('tx', 'a', { kind: 'expense', date: '2026-10-21', amount: 10000, currency: 'USD', enteredBy: 'u1', note: 'One' }),
          put('tx', 'b', { kind: 'expense', date: '2026-11-02', amount: 5000, currency: 'USD', enteredBy: 'u1', note: 'Two' }),
        ],
      });
      render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
      fireEvent.click(screen.getByRole('button', { name: 'Link existing payments' }));
      const dlg = screen.getByRole('dialog');
      fireEvent.click(within(dlg).getByRole('checkbox', { name: /One/ }));
      fireEvent.click(within(dlg).getByRole('checkbox', { name: /Two/ }));
      expect(within(dlg).getByRole('status').textContent).toBe('Installments left: 1, payments checked: 2. Linking more than the loan needs is allowed.');
    });

    it('is available on a closed loan too', () => {
      const { engine } = fakeEngine({ s1: [...base(), put('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 40000, installment: 10000, count: 4, firstDue: '2026-09-20', dueDay: 20, closed: true })] });
      render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
      expect(screen.getByRole('button', { name: 'Link existing payments' })).toBeTruthy();
    });

    it('unlink asks first, then puts the transaction back without debtId and the loan recurring link', async () => {
      const { engine, calls } = linkSeed();
      render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} debtId="d1" />);
      fireEvent.click(within(screen.getByTestId('pay-p1')).getByRole('button', { name: 'Unlink' }));
      expect(calls).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Yes, unlink' }));
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].e).toEqual({ op: 'put', type: 'tx', key: 'p1', data: { kind: 'expense', date: '2026-09-20', amount: 10000, currency: 'USD', enteredBy: 'u1', categoryId: 'c1' } });
      expect(await screen.findByText('0 of 4 paid, 4 left')).toBeTruthy();
      expect(engine.state('s1').tx.p1).toBeTruthy();
    });
  });

  it('the already-paid field explains what it creates', () => {
    const { engine } = fakeEngine({ s1: base() });
    render(<Debts spaceId="s1" engine={engine} session={session(['s1'])} />);
    expect(screen.getByText("Creates this many new payment records. If you already entered the payments as transactions, leave 0 and use 'Link existing payments' afterwards.")).toBeTruthy();
  });
});
