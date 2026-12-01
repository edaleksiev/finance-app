// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Transactions } from '../../src/ui/screens/Transactions';
import { chooseMode, resetStoreForTests, setScope } from '../../src/ui/store';
import { readWorkbook } from '../../src/import/excel';
import { setLang } from '../../src/i18n';
import { personName, type ScreenSession } from '../../src/ui/ctx';
import { fakeEngine, metaEv, put, session } from './fake';

const members = [{ userId: 'u1', displayName: 'User A' }, { userId: 'u2', displayName: 'User B' }];
const tx = (id: string, date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind: 'expense', date, amount, currency: 'USD', enteredBy: 'u1', ...extra });

function width(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
  window.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  setLang('en');
  resetStoreForTests();
  location.hash = '#/transactions';
  width(390);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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
const view = (engine: ReturnType<typeof fakeEngine>['engine'], s: ScreenSession = session(['s1'])) => render(<Transactions engine={engine} session={s} />);
/** Opens the edit dialog of a row (its first button: the row itself on a phone, the description in the table). */
const openRow = (id: string) => fireEvent.click(within(screen.getByTestId(`tx-${id}`)).getAllByRole('button')[0]);
const dayHeads = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.querySelector('time')?.getAttribute('datetime'));

describe('Transactions (migrated from TxList)', () => {
  it('groups by day newest first within the period and shows names', () => {
    const { engine } = setup();
    view(engine);
    expect(dayHeads()).toEqual(['2026-11-08', '2026-11-05', '2026-11-02']);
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

  it('bulk set category never selects or patches income rows', async () => {
    const { engine, calls } = setup();
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    const box = (id: string) => within(screen.getByTestId(`tx-${id}`)).getByRole('checkbox') as HTMLInputElement;
    expect(box('t4').disabled).toBe(false); // selectable (e.g. for delete), but never patched
    fireEvent.click(box('t4'));
    fireEvent.click(box('t2'));
    fireEvent.change(screen.getByLabelText('Set category'), { target: { value: 'c2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toMatchObject({ key: 't2' });
  });

  it('a category filter does not list an income that still carries that category', () => {
    const { engine } = fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
        tx('e1', '2026-11-02', 1000, { categoryId: 'c1', note: 'lunch' }),
        put('tx', 'i1', { kind: 'income', date: '2026-11-03', amount: 5000, currency: 'USD', enteredBy: 'u1', categoryId: 'c1', note: 'gift' }),
      ],
    });
    view(engine);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'c1' } });
    expect(screen.queryByTestId('tx-e1')).not.toBeNull();
    expect(screen.queryByTestId('tx-i1')).toBeNull();
  });

  it('edit patches only changed fields; delete needs an in-page confirm', async () => {
    const { engine, calls } = setup();
    const confirm = vi.spyOn(window, 'confirm');
    view(engine);
    openRow('t1');
    const dlg = screen.getByRole('dialog');
    expect((within(dlg).getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(within(dlg).getAllByRole('textbox')[1], { target: { value: '12,50' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toEqual({ op: 'patch', type: 'tx', key: 't1', data: { amount: 1250 } });

    openRow('t1');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(calls.length).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].e).toEqual({ op: 'del', type: 'tx', key: 't1' });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('Transactions robustness (migrated)', () => {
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
    openRow('t1');
    const dlg = screen.getByRole('dialog');
    fireEvent.input(within(dlg).getAllByRole('textbox')[1], { target: { value: '12,50' } });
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
    setScope({ kind: 'space', spaceId: 's1' });
    view(engine, session(['s1', 's2']));
    openRow('l1');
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

  it('starts filtered by the category param (migrated from the routing test)', () => {
    location.hash = '#/transactions?category=c2';
    const { engine } = setup();
    view(engine);
    expect(screen.queryAllByTestId(/^tx-/).length).toBe(0);
    cleanup();
    location.hash = '#/transactions?category=c1';
    view(engine);
    expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid)).toEqual(['tx-t1']);
  });
});

/** Two spaces in different currencies, plus the admin space, for the scope tests. */
const multi = () =>
  fakeEngine({
    adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members })],
    s1: [
      metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
      put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
      tx('t1', '2026-11-02', 1000, { categoryId: 'c1', note: 'first' }),
      put('tx', 'i1', { kind: 'income', date: '2026-11-03', amount: 9000, currency: 'USD', enteredBy: 'u1', note: 'pay' }),
      put('transfer', 'o1', { transferId: 'T', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
    ],
    s2: [
      metaEv({ id: 's2', name: 'Space 2', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members }),
      put('category', 'k1', { name: 'Food', icon: 'F', color: '#fff' }),
      put('tx', 'e1', { kind: 'expense', date: '2026-11-06', amount: 4000, currency: 'EUR', enteredBy: 'u2', categoryId: 'k1', note: 'euro shop' }),
    ],
  });

describe('Transactions scope', () => {
  it('All: rows of every scope space; the space filter lists scope spaces only', () => {
    const { engine } = multi();
    view(engine, session(['s1', 's2', 'adm']));
    expect(screen.getAllByTestId(/^tx-/).length).toBe(4);
    const opts = within(screen.getByLabelText('Space')).getAllByRole('option').map((o) => o.textContent);
    expect(opts).toEqual(['Space: All', 'Space 1', 'Space 2']);
    fireEvent.change(screen.getByLabelText('Space'), { target: { value: 's2' } });
    expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid)).toEqual(['tx-e1']);
  });

  it('single-space scope: only that space, no space filter', () => {
    setScope({ kind: 'space', spaceId: 's2' });
    const { engine } = multi();
    view(engine, session(['s1', 's2', 'adm']));
    expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid)).toEqual(['tx-e1']);
    expect(screen.queryByLabelText('Space')).toBeNull();
  });

  it('summary: income, expenses and transfers per currency, never summed; count of the filter', () => {
    const { engine } = multi();
    view(engine, session(['s1', 's2']));
    expect(screen.getByTestId('sum-income').textContent).toContain('90,00 USD');
    const exp = screen.getByTestId('sum-expense').textContent!;
    expect(exp).toContain('10,00 USD');
    expect(exp).toContain('40,00 €');
    expect(screen.getByTestId('sum-transfer').textContent).toContain('5,00 USD');
    expect(screen.getByTestId('sum-count').textContent).toContain('4');
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'expense' } });
    expect(screen.getByTestId('sum-count').textContent).toContain('2');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('a member never sees a space they do not hold', () => {
    const { engine } = multi();
    const m: ScreenSession = { userId: 'u2', keyring: { spaceIds: () => ['s2'] }, keyFile: {} };
    setScope({ kind: 'space', spaceId: 's1' }); // stale or hand-made scope
    view(engine, m);
    expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid)).toEqual(['tx-e1']);
    expect(screen.queryByText('first')).toBeNull();
  });

  it('a transfer from a space the user does not hold does not name it', () => {
    const { engine } = fakeEngine({
      s2: [
        metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('transfer', 'in1', { transferId: 'T', direction: 'in', counterpartSpaceId: 'hidden-space', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
      ],
    });
    view(engine, { userId: 'u2', keyring: { spaceIds: () => ['s2'] }, keyFile: {} });
    expect(screen.getByText('with another space')).toBeTruthy();
    expect(document.body.textContent).not.toContain('hidden-space');
  });

  it('bulk select spans spaces; set category is limited to expenses of one space', () => {
    const { engine } = multi();
    view(engine, session(['s1', 's2']));
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(within(screen.getByTestId('tx-e1')).getByRole('checkbox'));
    const t1 = within(screen.getByTestId('tx-t1')).getByRole('checkbox') as HTMLInputElement;
    expect(t1.disabled).toBe(false);
    const opts = within(screen.getByLabelText('Set category')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(opts).toEqual(['', 'k1']);
    fireEvent.click(t1);
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect((screen.getByLabelText('Set category') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/expense rows of one space/)).toBeTruthy();
  });

  it('empty vault renders without errors or NaN', () => {
    const { engine } = fakeEngine({ s1: [metaEv({ id: 's1', name: 'Space 1', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members })] });
    view(engine);
    expect(screen.getByText('No transactions in this period.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('NaN');
  });
});

describe('Transactions layout and form', () => {
  it('desktop: a table with the columns; single space hides the Space column', () => {
    width(1440);
    const { engine } = multi();
    const { container, unmount } = view(engine, session(['s1', 's2']));
    const heads = [...container.querySelectorAll('.k-table th')].map((th) => th.textContent);
    expect(heads).toEqual(['Description', 'Type', 'Category', 'Member', 'Space', 'Date', 'Amount', 'Actions']);
    expect(screen.getByTestId('tx-t1').tagName).toBe('TR');
    unmount();
    setScope({ kind: 'space', spaceId: 's1' });
    const r = view(engine, session(['s1', 's2']));
    expect([...r.container.querySelectorAll('.k-table th')].map((th) => th.textContent)).not.toContain('Space');
  });

  it('desktop: the row menu edits and deletes', async () => {
    width(1440);
    const { engine, calls } = setup();
    view(engine);
    fireEvent.click(within(screen.getByTestId('tx-t1')).getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dlg = screen.getByRole('dialog', { name: 'Edit transaction' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0].e).toEqual({ op: 'del', type: 'tx', key: 't1' });
  });

  it('?add=1&date= opens the add form with that date: Modal on desktop', () => {
    width(1440);
    location.hash = '#/transactions?add=1&date=2026-12-03';
    const { engine } = setup();
    view(engine);
    const dlg = screen.getByRole('dialog', { name: 'Add transaction' });
    expect(dlg.classList.contains('k-modal')).toBe(true);
    expect((dlg.querySelector('input[type=date]') as HTMLInputElement).value).toBe('2026-12-03');
  });

  it('phone: the add form opens as a Sheet; closing it leaves ?add', () => {
    location.hash = '#/transactions?add=1&category=c1';
    const { engine } = setup();
    view(engine);
    const dlg = screen.getByRole('dialog', { name: 'Add transaction' });
    expect(dlg.classList.contains('k-sheet')).toBe(true);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Close' }));
    expect(location.hash).toBe('#/transactions?category=c1');
  });

  it('the Add transaction button opens the form', () => {
    width(1440);
    const { engine } = setup();
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(location.hash).toBe('#/transactions?add=1');
  });

  it('closing a dialog opened from the row menu returns focus to that row\'s menu button', async () => {
    width(1440);
    const { engine } = setup();
    view(engine);
    const trigger = within(screen.getByTestId('tx-t2')).getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    const dlg = screen.getByRole('dialog', { name: 'Edit transaction' });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe('Transactions polish', () => {
  it('summary lists the base currency first, then the others alphabetically, never by amount', () => {
    const { engine } = fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['EUR', 'TRY', 'USD'], baseCurrency: 'EUR', periodStartDay: 1, members }),
        put('tx', 'a', { kind: 'expense', date: '2026-11-02', amount: 900000, currency: 'TRY', enteredBy: 'u1' }),
        put('tx', 'b', { kind: 'expense', date: '2026-11-02', amount: 500000, currency: 'USD', enteredBy: 'u1' }),
        put('tx', 'c', { kind: 'expense', date: '2026-11-02', amount: 100, currency: 'EUR', enteredBy: 'u1' }),
      ],
    });
    view(engine);
    const vals = [...screen.getByTestId('sum-expense').querySelectorAll('.k-stat-value')].map((v) => v.textContent);
    expect(vals.map((v) => (v!.includes('€') ? 'EUR' : v!.includes('USD') ? 'USD' : 'TRY'))).toEqual(['EUR', 'TRY', 'USD']);
  });

  it('phone cards: no separator character can start a wrapped meta line', () => {
    const { engine } = multi();
    view(engine, session(['s1', 's2']));
    const meta = within(screen.getByTestId('tx-e1')).getByText('Space 2').parentElement!;
    expect(meta.textContent).not.toContain('·');
    expect(within(screen.getByTestId('tx-e1')).getByText('Space 2').classList.contains('txp-chip')).toBe(true);
  });

  it('?date= and ?category= apply again when the hash changes on the open page', async () => {
    const { engine } = setup();
    view(engine);
    expect(screen.getAllByTestId(/^tx-/).length).toBe(4);
    location.hash = '#/transactions?date=2026-11-05';
    await waitFor(() => expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid).sort()).toEqual(['tx-t2', 'tx-t3']));
    location.hash = '#/transactions?category=c1';
    await waitFor(() => expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid)).toEqual(['tx-t1']));
    location.hash = '#/transactions?date=2026-11-08';
    await waitFor(() => expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid)).toEqual(['tx-t4']));
  });
});

describe('Transactions: authors who are not members', () => {
  const gone = () =>
    fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        tx('t1', '2026-11-02', 1000, { note: 'kept', enteredBy: 'u-removed-0001' }),
      ],
    });
  it('personName: a missing name is "Others"', () => {
    expect(personName('User A')).toBe('User A');
    expect(personName(undefined)).toBe('Others');
  });
  it('are named "Others" (localised), never by their raw id: phone cards, tablet cards, desktop table', () => {
    for (const [lang, label] of [['en', 'Others'], ['tr', 'Diğerleri']] as const) {
      setLang(lang);
      for (const w of [390, 820, 1440]) {
        width(w);
        const { engine } = gone();
        const { unmount } = view(engine);
        const row = screen.getByTestId('tx-t1');
        expect(row.textContent).not.toContain('u-removed-0001');
        expect(row.textContent).toContain(label);
        unmount();
      }
    }
  });

  it('period and custom dates live in the URL: ?from=&to= and ?p= apply, and changes are written back', async () => {
    const { engine } = setup();
    location.hash = '#/transactions?from=2026-11-05&to=2026-11-05';
    view(engine);
    expect(screen.getAllByTestId(/^tx-/).map((r) => r.dataset.testid).sort()).toEqual(['tx-t2', 'tx-t3']);
    fireEvent.click(screen.getByRole('button', { name: 'Use periods' }));
    expect(location.hash).toBe('#/transactions');
    fireEvent.click(screen.getByLabelText('Previous period'));
    expect(location.hash).toBe('#/transactions?p=-1');
    expect(screen.getByText('old')).toBeTruthy();
    location.hash = '#/transactions?p=0';
    await waitFor(() => expect(screen.queryByText('old')).toBeNull());
  });
});

describe('Transactions: Export to Excel', () => {
  const grab = () => {
    const blobs: Blob[] = [];
    const names: string[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => (blobs.push(b), 'blob:x');
    (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    return { blobs, names };
  };
  it('trusted device: downloads at once exactly the listed rows (search applies)', async () => {
    chooseMode('trusted');
    const { engine } = setup();
    const out = grab();
    view(engine);
    fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(out.blobs.length).toBe(1);
    expect(out.names[0]).toBe('transactions_2026-11-01_2026-11-30.xlsx');
    const rows = (await readWorkbook(out.blobs[0])).sheets[0].rows;
    expect(rows[0][0]).toBe('Date');
    expect(rows[1]).toEqual(['2026-11-05', 'Expense', 'Space 1', 'Uncategorized', 'second', -20, 'USD', 'User B']);
    expect(rows.filter((r) => r[0] && String(r[0]).startsWith('2026')).length).toBe(1);
  });
  it('income rows read "Income" in the category column, like the list, whatever category is stored', async () => {
    chooseMode('trusted');
    const { engine } = fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
        put('tx', 'old-inc', { kind: 'income', date: '2026-11-04', amount: 5000, currency: 'USD', enteredBy: 'u1', categoryId: 'c1' }),
        put('tx', 'new-inc', { kind: 'income', date: '2026-11-06', amount: 7000, currency: 'USD', enteredBy: 'u1' }),
      ],
    });
    const out = grab();
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
    const rows = (await readWorkbook(out.blobs[0])).sheets[0].rows;
    expect(rows.slice(1, 3).map((r) => [r[1], r[3]])).toEqual([['Income', 'Income'], ['Income', 'Income']]);
  });
  it('a transfer whose other leg is hidden by the space filter exports only the visible leg', async () => {
    chooseMode('trusted');
    const { engine } = fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('transfer', 'o1', { transferId: 'T', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
      ],
      s2: [
        metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('transfer', 'i1', { transferId: 'T', direction: 'in', counterpartSpaceId: 's1', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
      ],
    });
    const out = grab();
    view(engine, session(['s1', 's2']));
    fireEvent.change(screen.getByLabelText('Space'), { target: { value: 's1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
    const rows = (await readWorkbook(out.blobs[0])).sheets[0].rows;
    const data = rows.slice(1).filter((r) => r[0] && String(r[0]).startsWith('2026'));
    expect(data).toEqual([['2026-11-04', 'Transfer out', 'Space 1', null, null, -5, 'USD', 'User A']]);
  });
  it('the export button is disabled when the list is empty', () => {
    const { engine } = setup();
    view(engine);
    fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'nothing matches this' } });
    expect((screen.getByRole('button', { name: 'Export to Excel' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('ephemeral mode asks first and writes the file only after confirming', async () => {
    chooseMode('ephemeral');
    const { engine } = setup();
    const out = grab();
    view(engine);
    fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('not encrypted');
    expect(out.blobs.length).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Download anyway' }));
    expect(out.blobs.length).toBe(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('Transactions: date input while typing the year', () => {
  it('applies a custom date only once the year is 2000-2100; earlier drafts stay incomplete', () => {
    const { engine } = setup();
    location.hash = '#/transactions?from=2026-11-01&to=2026-11-30';
    view(engine);
    const from = screen.getByLabelText('From') as HTMLInputElement;
    for (const draft of ['0002-11-01', '0020-11-01', '0202-11-01']) {
      fireEvent.input(from, { target: { value: draft } });
      expect(location.hash).toBe('#/transactions?from=2026-11-01&to=2026-11-30');
      expect(from.value).toBe(draft);
    }
    fireEvent.input(from, { target: { value: '2025-11-01' } });
    expect(location.hash).toBe('#/transactions?from=2025-11-01&to=2026-11-30');
  });
  it('a URL with an out-of-range year is not applied', () => {
    const { engine } = setup();
    location.hash = '#/transactions?from=0002-11-01&to=2026-11-30';
    view(engine);
    expect(screen.getByTestId('period')).toBeTruthy(); // period mode, not custom
  });
});

describe('Transactions: income rows and carry-over card', () => {
  const inc = () =>
    fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD', 'EUR'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
        // an old income that still carries a category in storage
        put('tx', 'old-inc', { kind: 'income', date: '2026-11-04', amount: 5000, currency: 'USD', enteredBy: 'u1', categoryId: 'c1' }),
        put('tx', 'new-inc', { kind: 'income', date: '2026-11-06', amount: 7000, currency: 'USD', enteredBy: 'u1' }),
        // before the period: USD +100,00 -30,00 = 70,00 ; EUR -20,00
        put('tx', 'p1', { kind: 'income', date: '2026-10-10', amount: 10000, currency: 'USD', enteredBy: 'u1' }),
        tx('p2', '2026-10-12', 3000),
        put('tx', 'p3', { kind: 'expense', date: '2026-10-15', amount: 2000, currency: 'EUR', enteredBy: 'u1' }),
      ],
    });

  it('all income rows show the income icon and label, whatever the stored category', () => {
    const { engine } = inc();
    view(engine);
    for (const id of ['old-inc', 'new-inc']) {
      const row = screen.getByTestId(`tx-${id}`);
      expect(row.querySelector('.txp-icon.k-income')).toBeTruthy();
      expect(row.querySelector('.txp-emoji')).toBeNull();
      expect(row.textContent).toContain('Income');
      expect(row.textContent).not.toContain('Food');
      expect(row.textContent).not.toContain('Uncategorized');
    }
  });

  it('carry-over card: signed balance at the day before the range, per currency, base first', () => {
    const { engine } = inc();
    view(engine);
    const card = screen.getByTestId('sum-carry');
    expect(card.textContent).toContain('From previous period');
    const lines = [...card.querySelectorAll('.k-stat-value')].map((e) => e.textContent);
    expect(lines).toEqual(['+70,00 USD', '-20,00 €']);
  });

  it('carry-over follows the selected range', () => {
    const { engine } = inc();
    view(engine);
    fireEvent.click(screen.getByLabelText('Previous period'));
    const lines = [...screen.getByTestId('sum-carry').querySelectorAll('.k-stat-value')].map((e) => e.textContent);
    expect(lines).toEqual(['0,00 USD', '0,00 €']);
  });
});

describe('Transactions select all and bulk delete', () => {
  const enter = () => fireEvent.click(screen.getByRole('button', { name: 'Select' }));
  const all = () => fireEvent.click(screen.getByRole('button', { name: /^(Select all in list|Clear selection)/ }));
  const box = (id: string) => within(screen.getByTestId(`tx-${id}`)).getByRole('checkbox') as HTMLInputElement;
  const pairs = () =>
    fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        tx('a1', '2026-11-02', 1000, { note: 'one' }),
        put('tx', 'a2', { kind: 'income', date: '2026-11-03', amount: 9000, currency: 'USD', enteredBy: 'u1', note: 'two' }),
        put('transfer', 'o1', { transferId: 'T', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
        put('exchange', 'x1', { date: '2026-11-05', fromAmount: 300, fromCurrency: 'USD', toAmount: 270, toCurrency: 'EUR', enteredBy: 'u1' }),
      ],
      s2: [
        metaEv({ id: 's2', name: 'Space 2', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members }),
        put('transfer', 'i1', { transferId: 'T', direction: 'in', counterpartSpaceId: 's1', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
        put('tx', 'b1', { kind: 'expense', date: '2026-11-06', amount: 4000, currency: 'EUR', enteredBy: 'u2', note: 'euro shop' }),
      ],
    });

  it('select all picks exactly the filtered rows; pressing again clears; boxes keep working', () => {
    const { engine } = setup();
    view(engine);
    enter();
    expect(screen.getByRole('button', { name: 'Select all in list (4)' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'expense' } });
    expect(screen.getByRole('button', { name: 'Select all in list (3)' })).toBeTruthy();
    all();
    expect(screen.getByText('3 selected')).toBeTruthy();
    expect(box('t1').checked && box('t2').checked && box('t3').checked).toBe(true);
    fireEvent.click(box('t2'));
    expect(screen.getByText('2 selected')).toBeTruthy();
    all();
    expect(screen.getByText('3 selected')).toBeTruthy();
    all();
    expect(screen.getByText('0 selected')).toBeTruthy();
    // a custom range limits the list and so the selection (the old row is outside the period)
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: '' } });
    all();
    expect(screen.getByText('4 selected')).toBeTruthy();
    expect(screen.queryByText('old')).toBeNull();
  });

  it('select all follows a custom date range', () => {
    const { engine } = setup();
    location.hash = '#/transactions?from=2026-11-04&to=2026-11-09';
    view(engine);
    enter();
    all();
    expect(screen.getByText('3 selected')).toBeTruthy(); // t2, t3 (11-05) and t4 (11-08)
    expect(screen.queryByTestId('tx-t1')).toBeNull();
  });

  it('income, transfer and exchange rows are selectable', () => {
    const { engine } = pairs();
    view(engine, session(['s1', 's2']));
    enter();
    for (const id of ['a2', 'o1', 'x1', 'i1']) expect(box(id).disabled).toBe(false);
  });

  it('the confirm dialog shows count, per space, date range and per-currency totals', () => {
    const { engine } = pairs();
    view(engine, session(['s1', 's2']));
    enter();
    all();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    const dlg = screen.getByRole('dialog', { name: 'Delete selected items' });
    const txt = dlg.textContent ?? '';
    expect(txt).toContain('6 items');
    expect(txt).toContain('Space 1: 4');
    expect(txt).toContain('Space 2: 2');
    expect(txt).toMatch(/2 Nov 2026 to 6 Nov 2026/);
    // USD: -10.00 +90.00 -5.00 +5.00 -3.00 = +77.00 ; EUR: +2.70 -40.00 = -37.30 (never summed together)
    expect(within(dlg).getByText('+77,00 USD')).toBeTruthy();
    expect(within(dlg).getByText('-37,30 €')).toBeTruthy();
    expect(txt).toContain('cannot be undone');
    expect((within(dlg).getByRole('link', { name: 'Download a backup first' }) as HTMLAnchorElement).getAttribute('href')).toBe('#/settings');
  });

  it('deletes everything selected, clears the selection; a transfer with both legs selected deletes each once', async () => {
    const { engine, calls } = pairs();
    view(engine, session(['s1', 's2']));
    enter();
    all();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete 6 items' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.length).toBe(6);
    expect(new Set(calls.map((c) => `${c.spaceId}:${c.e.key}`)).size).toBe(6);
    expect(calls.every((c) => c.e.op === 'del')).toBe(true);
    expect(screen.getByText('No transactions in this period.')).toBeTruthy();
    expect(screen.getByText('0 selected')).toBeTruthy();
  });

  it('a failure keeps the remaining rows selected, shows the error, and retry continues', async () => {
    const { engine, calls, failAttempts } = pairs();
    failAttempts(3);
    view(engine, session(['s1', 's2']));
    enter();
    all();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete 6 items' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeTruthy();
    expect(calls.length).toBe(2);
    expect(screen.getByText('4 selected')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('No transactions in this period.')).toBeTruthy();
    expect(new Set(calls.map((c) => `${c.spaceId}:${c.e.key}`)).size).toBe(calls.length);
  });

  it('cancel closes the dialog without deleting', () => {
    const { engine, calls } = pairs();
    view(engine, session(['s1', 's2']));
    enter();
    all();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.length).toBe(0);
  });

  it('a member selects only rows of spaces they hold', () => {
    const { engine } = multi();
    view(engine, { userId: 'u2', keyring: { spaceIds: () => ['s2'] }, keyFile: {} });
    enter();
    expect(screen.getByRole('button', { name: /^Select all in list \(1\)/ })).toBeTruthy();
    all();
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(within(screen.getByRole('dialog')).getByText(/Space 2: 1/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Space 1: ');
  });
});

describe('Transactions bulk fixes', () => {
  const enter = () => fireEvent.click(screen.getByRole('button', { name: 'Select' }));
  const box = (id: string) => within(screen.getByTestId(`tx-${id}`)).getByRole('checkbox') as HTMLInputElement;
  const two = () =>
    fakeEngine({
      s1: [
        metaEv({ id: 's1', name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('category', 'c1', { name: 'Food', icon: 'F', color: '#fff' }),
        tx('a1', '2026-11-02', 1000, { categoryId: 'c1' }),
        put('transfer', 'o1', { transferId: 'T', direction: 'out', counterpartSpaceId: 's2', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
      ],
      s2: [
        metaEv({ id: 's2', name: 'Space 2', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members }),
        put('category', 'k1', { name: 'Food', icon: 'F', color: '#fff' }),
        tx('b1', '2026-11-03', 2000),
        put('transfer', 'i1', { transferId: 'T', direction: 'in', counterpartSpaceId: 's1', date: '2026-11-04', amount: 500, currency: 'USD', enteredBy: 'u1' }),
      ],
    });
  const s12 = () => session(['s1', 's2']);

  it('a stale delete error is gone when the dialog is reopened', async () => {
    const { engine, failAttempts } = two();
    failAttempts(1);
    view(engine, s12());
    enter();
    fireEvent.click(box('a1'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete 1 item' }));
    await within(screen.getByRole('dialog')).findByRole('alert');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).queryByRole('alert')).toBeNull();
    expect(within(dlg).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a transfer leg hidden by a filter is listed in the dialog and counted per space', () => {
    const { engine } = two();
    view(engine, s12());
    fireEvent.change(screen.getByLabelText('Space'), { target: { value: 's1' } });
    enter();
    fireEvent.click(box('o1'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
    const txt = screen.getByRole('dialog').textContent ?? '';
    expect(txt).toContain('2 items will be deleted'); // the hidden linked leg counts too
    expect(screen.getByRole('dialog').querySelector('button.danger')?.textContent).toBe('Delete 2 items');
    expect(txt).toContain('+1 linked transfer legs in other spaces will also be deleted: Space 2');
    expect(txt).toContain('Space 1: 1');
    expect(txt).toContain('Space 2: 1');
    expect(txt).toContain('0,00 USD'); // both legs counted: the signed total nets out
  });

  it('a chosen category never carries over to another space', async () => {
    const { engine, calls } = two();
    view(engine, s12());
    enter();
    fireEvent.click(box('a1'));
    fireEvent.change(screen.getByLabelText('Set category'), { target: { value: 'c1' } });
    fireEvent.click(box('a1')); // nothing selected
    fireEvent.click(box('b1')); // expense of the other space
    expect((screen.getByLabelText('Set category') as HTMLSelectElement).value).toBe('');
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.length).toBe(0);
  });

  it('a category chosen earlier does not come back when the selection returns to its space', () => {
    const { engine } = two();
    view(engine, s12());
    enter();
    fireEvent.click(box('a1'));
    fireEvent.change(screen.getByLabelText('Set category'), { target: { value: 'c1' } });
    fireEvent.click(box('a1'));
    fireEvent.click(box('b1'));
    fireEvent.click(box('b1'));
    fireEvent.click(box('a1'));
    expect((screen.getByLabelText('Set category') as HTMLSelectElement).value).toBe('');
  });

  it('switching the scope clears the selection', async () => {
    const { engine } = two();
    view(engine, s12());
    enter();
    fireEvent.click(screen.getByRole('button', { name: /^Select all/ }));
    expect(screen.getByText(/^[1-9]\d* selected$/)).toBeTruthy();
    act(() => setScope({ kind: 'space', spaceId: 's1' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Delete selected' }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.queryByText(/[1-9]\d* selected/)).toBeNull();
  });
});
