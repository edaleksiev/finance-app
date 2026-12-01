// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Reports } from '../../src/ui/screens/Reports';
import { ReportPrint } from '../../src/ui/screens/ReportPrint';
import { App } from '../../src/ui/App';
import { chooseMode, resetStoreForTests, setScope, startSession } from '../../src/ui/store';
import { setRemoteFactoryForTests } from '../../src/ui/remoteFactory';
import { setLang } from '../../src/i18n';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { createVault, setKdfIterationsForTests } from '../../src/vault/vault';
import type { ScreenSession } from '../../src/ui/ctx';
import { bucketFor, categoryRows, checkCustom, memberRows, minOffset, parseOffset, presetRange, previousRange, shiftedRange, yearOverYear } from '../../src/domain/reports';
import readExcelFile from 'read-excel-file/node';
import { exportExcelSpaces } from '../../src/export/excel';
import { LineCompare } from '../../src/ui/charts/LineCompare';
import { DEFAULT_FORMAT } from '../../src/core/money';
import { fakeEngine, metaEv, put } from './fake';

const downloads = vi.hoisted(() => ({ calls: [] as { blob: Blob; name: string }[] }));
vi.mock('../../src/ui/download', async (orig) => ({
  ...(await orig<typeof import('../../src/ui/download')>()),
  downloadBlob: (blob: Blob, name: string) => downloads.calls.push({ blob, name }),
}));

const A = { userId: 'u1', displayName: 'User A' };
const B = { userId: 'u2', displayName: 'User B' };
const C = { userId: 'u3', displayName: 'User C' };
const tx = (id: string, kind: 'income' | 'expense', date: string, amount: number, extra: Record<string, unknown> = {}) =>
  put('tx', id, { kind, date, amount, currency: 'EUR', enteredBy: 'u1', ...extra });

/** p: personal (User A, pay period from the 26th); s: shared (A + B); fx: EUR + TRY; o: not held (User C). */
const data = () =>
  fakeEngine({
    adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: [A] })],
    p: [
      metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 26, members: [A] }),
      put('category', 'food', { name: 'Groceries' }),
      put('category', 'home', { name: 'Housing' }),
      tx('i1', 'income', '2026-11-02', 300000, { note: 'Salary' }),
      tx('e1', 'expense', '2026-11-05', 40000, { categoryId: 'food' }),
      tx('e2', 'expense', '2026-11-10', 60000, { categoryId: 'home' }),
      tx('e3', 'expense', '2026-10-10', 20000, { categoryId: 'food' }),
      tx('e4', 'expense', '2025-11-10', 10000, { categoryId: 'food' }),
      tx('e5', 'expense', '2026-09-03', 1000, { categoryId: 'food' }),
      tx('e6', 'expense', '2026-10-08', 1000, { categoryId: 'food' }),
      tx('ux', 'expense', '2026-11-12', 5000, { categoryId: 'food', enteredBy: 'gone' }),
      put('transfer', 't1', { transferId: 'x1', direction: 'out', counterpartSpaceId: 'o', date: '2026-11-15', amount: 7000, currency: 'EUR', enteredBy: 'u1' }),
    ],
    s: [
      metaEv({ id: 's', name: 'Shared', kind: 'shared', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: [A, B] }),
      tx('s1', 'expense', '2026-11-11', 20000, { enteredBy: 'u2' }),
    ],
    fx: [
      metaEv({ id: 'fx', name: 'Second currency', currencies: ['EUR', 'TRY'], baseCurrency: 'EUR', periodStartDay: 1, members: [A] }),
      put('tx', 'ty', { kind: 'expense', date: '2026-11-20', amount: 30000, currency: 'TRY', enteredBy: 'u1' }),
    ],
    o: [metaEv({ id: 'o', name: 'Other', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: [C] })],
  });
const sess = (ids = ['adm', 'p', 's', 'fx']): ScreenSession => ({ userId: 'u1', displayName: 'User A', keyring: { spaceIds: () => ids }, keyFile: { adminSpaceId: 'adm' } });
const sp = (engine: ReturnType<typeof data>['engine'], ids: string[]) => ids.map((id) => ({ id, state: engine.state(id) }));

const show = (hash: string, engine = data().engine, s: ScreenSession = sess()) => {
  location.hash = hash;
  return render(<Reports engine={engine} session={s} />);
};
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const rowsOf = (testId: string) => [...screen.getByTestId(testId).querySelectorAll('tbody tr')];

beforeAll(() => setKdfIterationsForTests(1000));
afterAll(() => setKdfIterationsForTests(PBKDF2_ITERATIONS));
beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  setLang('en');
  resetStoreForTests();
  location.hash = '';
  downloads.calls = [];
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-27T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setRemoteFactoryForTests();
});

describe('report ranges (pure)', () => {
  it('granularity: days up to 31 days, weeks up to 16 weeks, then months', () => {
    expect(bucketFor({ from: '2026-11-01', to: '2026-11-30' })).toBe('day');
    expect(bucketFor({ from: '2026-09-01', to: '2026-10-10' })).toBe('week'); // 40 days
    expect(bucketFor({ from: '2026-01-01', to: '2026-04-22' })).toBe('week'); // 112 days
    expect(bucketFor({ from: '2026-01-01', to: '2026-04-23' })).toBe('month');
  });

  it('presets and the range to compare with', () => {
    expect(presetRange('week', '2026-11-27')).toEqual({ from: '2026-11-23', to: '2026-11-29' });
    expect(presetRange('month', '2026-11-27')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(presetRange('period', '2026-11-27', 26)).toEqual({ from: '2026-11-26', to: '2026-12-25' });
    expect(presetRange('period', '2026-11-25', 26)).toEqual({ from: '2026-10-26', to: '2026-11-25' });
    expect(presetRange('year', '2026-11-27')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(previousRange('month', { from: '2026-03-01', to: '2026-03-31' })).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousRange('period', { from: '2026-11-26', to: '2026-12-25' }, 26)).toEqual({ from: '2026-10-26', to: '2026-11-25' });
    expect(previousRange('custom', { from: '2026-09-01', to: '2026-10-10' })).toEqual({ from: '2026-07-23', to: '2026-08-31' });
  });

  it('shifted ranges: o steps back for week / month / period / year, clamped', () => {
    const T = '2026-11-27';
    expect(shiftedRange('year', T, 1, -1)).toEqual({ range: { from: '2025-01-01', to: '2025-12-31' }, offset: -1 });
    expect(shiftedRange('month', T, 1, -1).range).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(shiftedRange('month', T, 1, -11).range).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(shiftedRange('week', T, 1, -1).range).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(shiftedRange('period', T, 26, -1).range).toEqual({ from: '2026-10-26', to: '2026-11-25' });
    expect(shiftedRange('period', T, 26, -2).range).toEqual({ from: '2026-09-26', to: '2026-10-25' });
    expect(shiftedRange('month', T, 1, 0).range).toEqual(presetRange('month', T));
    expect(shiftedRange('month', T, 1, 5)).toEqual({ range: presetRange('month', T), offset: 0 });
    // comparison of a shifted range is the range before it
    expect(previousRange('year', shiftedRange('year', T, 1, -1).range)).toEqual({ from: '2024-01-01', to: '2024-12-31' });
    // absurd offsets stop at the year 2000
    expect(shiftedRange('year', T, 1, -99_999)).toEqual({ range: { from: '2000-01-01', to: '2000-12-31' }, offset: -26 });
    expect(shiftedRange('month', T, 1, -100_000_000).range.from).toBe('2000-01-01');
    expect(shiftedRange('week', T, 1, -99_999).range.from >= '2000-01-01').toBe(true);
    expect(shiftedRange('period', T, 26, -99_999).range.from >= '2000-01-01').toBe(true);
    // the earliest offset is computed directly: exact, and the range there is the first one starting in 2000
    expect(minOffset('year', T)).toBe(-26);
    expect(minOffset('month', T)).toBe(-(26 * 12 + 10));
    expect(shiftedRange('month', T, 1, minOffset('month', T)).range).toEqual({ from: '2000-01-01', to: '2000-01-31' });
    expect(minOffset('week', T)).toBe(-1403); // Mon 2026-11-23 back to Mon 2000-01-03
    expect(shiftedRange('week', T, 1, -1403).range.from).toBe('2000-01-03');
    expect(shiftedRange('week', T, 1, -1404).range.from).toBe('2000-01-03');
    // start day 26: period 2000-01 starts 1999-12-26, so the first usable one is 2000-02 (from 2000-01-26)
    expect(shiftedRange('period', T, 26, minOffset('period', T, 26)).range.from).toBe('2000-01-26');
    expect(minOffset('period', T, 1)).toBe(minOffset('month', T));
    expect(minOffset('year', '2000-06-01')).toBe(0);
    expect(shiftedRange('year', T, 1, -Number.MAX_SAFE_INTEGER).offset).toBe(-26);
    expect(parseOffset('-3')).toBe(-3);
    expect([parseOffset('2'), parseOffset('abc'), parseOffset('-1.5'), parseOffset(undefined), parseOffset('0')]).toEqual([0, 0, 0, 0, 0]);
  });

  it('custom ranges: valid dates, from <= to, at most 3 years', () => {
    expect(checkCustom('2026-01-01', '2026-01-01')).toBeNull();
    expect(checkCustom('2026-02-30', '2026-03-01')).toBe('invalid');
    expect(checkCustom('', '2026-03-01')).toBe('invalid');
    expect(checkCustom('2026-03-02', '2026-03-01')).toBe('order');
    expect(checkCustom('2023-01-01', '2025-12-31')).toBeNull();
    expect(checkCustom('2023-01-01', '2026-01-02')).toBe('tooLong');
    // typing a year digit by digit passes through valid-looking dates far outside the usable years
    expect(checkCustom('0002-03-15', '0002-03-20')).toBe('invalid');
    expect(checkCustom('1999-12-31', '2000-01-05')).toBe('invalid');
    expect(checkCustom('2100-12-30', '2101-01-01')).toBe('invalid');
    expect(checkCustom('2000-01-01', '2100-12-31')).toBe('tooLong');
  });

  it('year over year: 12 + 12 points per currency, no NaN', () => {
    const { engine } = data();
    const y = yearOverYear(sp(engine, ['p', 's', 'fx']), 2026, 'EUR', 'expense');
    expect(y).toHaveLength(12);
    expect(y.every((p) => Number.isFinite(p.current) && Number.isFinite(p.previous))).toBe(true);
    expect(y[10]).toEqual({ month: 11, current: 40000 + 60000 + 5000 + 20000, previous: 10000 });
    expect(yearOverYear([], 2026, 'EUR', 'income')).toHaveLength(12);
  });

  it('categories by name with share and change; members only from the scope spaces', () => {
    const { engine } = data();
    const rows = categoryRows(sp(engine, ['p']), { from: '2026-11-01', to: '2026-11-30' }, { from: '2026-10-01', to: '2026-10-31' }, 'EUR');
    expect(rows.map((r) => [r.name, r.amount, r.delta])).toEqual([
      ['Housing', 60000, null],
      ['Groceries', 45000, 114], // 21000 -> 45000
    ]);
    const m = memberRows(sp(engine, ['p']), { from: '2026-11-01', to: '2026-11-30' }, 'EUR');
    expect(m.rows.map((r) => r.name)).toEqual(['User A']);
    expect(m.others).toEqual({ income: 0, expense: 5000 });
  });
});

describe('Reports screen', () => {
  it('a 40-day custom range is charted in weekly buckets', () => {
    show('#/reports?range=custom&from=2026-09-01&to=2026-10-10');
    const rows = within(screen.getByTestId('rep-bars')).getAllByRole('row').slice(1);
    // ISO weeks from Mon 31 Aug to Mon 5 Oct
    expect(rows.map((r) => r.querySelector('th')!.textContent)).toEqual(['31.08', '07.09', '14.09', '21.09', '28.09', '05.10']);
    expect(screen.getByTestId('rep-range').textContent).toContain('1 Sept – 10 Oct 2026');
  });

  it('month range: daily buckets, summary with transfers in and out shown separately', () => {
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/reports?range=month');
    expect(within(screen.getByTestId('rep-bars')).getAllByRole('row')).toHaveLength(31); // header + 30 days
    expect(screen.getByTestId('stat-income').textContent).toContain('3.000,00 €');
    expect(screen.getByTestId('stat-expense').textContent).toContain('1.050,00 €');
    expect(screen.getByTestId('stat-savings').textContent).toContain('1.950,00 €');
    expect(screen.getByTestId('stat-transferIn').textContent).toContain('0,00 €');
    expect(screen.getByTestId('stat-transferOut').textContent).toContain('70,00 €');
  });

  it('year over year: 12 points for this year and 12 for last year', () => {
    show('#/reports?range=year');
    const yoy = screen.getByTestId('rep-yoy');
    // last year: all 12 months; this year: up to the current month (December is still to come)
    expect(yoy.querySelectorAll('.c-pt.b')).toHaveLength(12);
    expect(yoy.querySelectorAll('.c-pt.a')).toHaveLength(11);
    const rows = within(yoy).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(12);
    expect(rows[11].querySelectorAll('td')[0].textContent).toBe('—');
    expect(rows[10].querySelectorAll('td')[0].textContent).toBe('1.250,00 €');
    expect(yoy.textContent).not.toContain('NaN');
    expect(yoy.textContent).toContain('2026 vs 2025');
  });

  it('per-member rows only for members of the scope spaces', () => {
    const engine = data().engine;
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/reports?range=month', engine);
    const names = () => rowsOf('rep-members').map((r) => r.querySelector('td')!.textContent);
    expect(names()).toEqual(['User A', 'Others']);
    cleanup();
    setScope({ kind: 'all' });
    show('#/reports', engine);
    expect(names()).toContain('User B');
    expect(names()).not.toContain('User C'); // only in a space the user does not hold
    expect(screen.getByTestId('rep-members').textContent).not.toContain('gone');
  });

  it('default range: the pay period for a single space whose period starts after the 1st, otherwise the month', () => {
    const engine = data().engine;
    const ranges = ['Week', 'Month', 'Pay period', 'Year', 'Custom'];
    const checked = () => screen.getAllByRole('radio').filter((r) => ranges.includes(r.textContent ?? '') && r.getAttribute('aria-checked') === 'true').map((r) => r.textContent);
    setScope({ kind: 'space', spaceId: 'p' }); // period starts on the 26th
    show('#/reports', engine);
    expect(checked()).toEqual(['Pay period']);
    expect(screen.getByTestId('rep-range').textContent).toContain('26 Nov – 25 Dec');
    cleanup();
    setScope({ kind: 'space', spaceId: 's' }); // period starts on the 1st
    show('#/reports', engine);
    expect(checked()).toEqual(['Month']);
    cleanup();
    setScope({ kind: 'all' });
    show('#/reports', engine);
    expect(checked()).toEqual(['Month']);
    cleanup();
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/reports?range=month', engine); // an explicit choice wins
    expect(checked()).toEqual(['Month']);
  });

  it('per-space table only in the All scope; pay period only for a single space', () => {
    const engine = data().engine;
    show('#/reports', engine);
    expect(rowsOf('rep-spaces').map((r) => r.querySelector('td')!.textContent)).toEqual(['Personal', 'Shared', 'Second currency']);
    expect(screen.queryByRole('radio', { name: 'Pay period' })).toBeNull();
    cleanup();
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/reports?range=period', engine);
    expect(screen.queryByTestId('rep-spaces')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Pay period' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('rep-range').textContent).toContain('26 Nov – 25 Dec');
  });

  it('category table: amount, share and change against the previous range; donut alongside', () => {
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/reports?range=month');
    const rows = rowsOf('rep-cats').map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(rows[0]).toEqual(['Housing', '600,00 €', '57,1%', 'New']);
    expect(rows[1]).toEqual(['Groceries', '450,00 €', '42,9%', '+114%']);
    expect(screen.getByTestId('rep-donut').querySelector('svg')).toBeTruthy();
  });

  it('several currencies: a switcher; figures for the chosen currency only, never summed', async () => {
    show('#/reports');
    const pick = screen.getByRole('radiogroup', { name: 'Figures in' });
    expect(screen.getByTestId('stat-expense').textContent).toContain('€');
    fireEvent.click(within(pick).getByRole('radio', { name: 'TRY' }));
    await settle();
    expect(location.hash).toContain('cur=TRY');
    expect(screen.getByTestId('stat-expense').textContent).toContain('300,00 ₺');
    expect(screen.getByTestId('stat-expense').textContent).not.toContain('€');
  });

  it('custom range: inputs validated, an invalid range shows an error and keeps the URL', async () => {
    show('#/reports?range=custom&from=2026-09-01&to=2026-10-10');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-20' } });
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('on or before');
    expect(location.hash).toContain('from=2026-09-01');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-01' } });
    await settle();
    expect(location.hash).toContain('from=2026-10-01');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('choosing a range updates the URL; print link carries the same state', async () => {
    show('#/reports');
    fireEvent.click(screen.getByRole('radio', { name: 'Year' }));
    await settle();
    expect(location.hash).toBe('#/reports?range=year');
    expect(screen.getByRole('link', { name: /Print/ }).getAttribute('href')).toBe('#/reports/print?range=year');
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    await settle();
    expect(location.hash).toBe('#/reports?range=custom&from=2026-01-01&to=2026-12-31');
  });

  it('arrows move the range back and forth; offset survives print and currency links; kind change resets it', async () => {
    setScope({ kind: 'space', spaceId: 'fx' });
    show('#/reports?range=year&cur=TRY');
    expect(screen.getByTestId('rep-range').textContent).toBe('2026');
    const next = screen.getByRole('button', { name: /^Next/ }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous: 2025' }));
    await settle();
    expect(location.hash).toBe('#/reports?range=year&cur=TRY&o=-1');
    expect(screen.getByTestId('rep-range').textContent).toBe('2025');
    expect(screen.getByTestId('rep-yoy').textContent).toContain('2025');
    expect(screen.getByRole('link', { name: /Print/ }).getAttribute('href')).toBe('#/reports/print?range=year&cur=TRY&o=-1');
    expect((screen.getByRole('button', { name: 'Next: 2026' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'EUR' }));
    await settle();
    expect(location.hash).toContain('o=-1');
    fireEvent.click(screen.getByRole('radio', { name: 'Month' }));
    await settle();
    expect(location.hash).not.toContain('o=');
    expect(screen.getByTestId('rep-range').textContent).toBe('November 2026');
  });

  it('Previous is disabled at the earliest range (the year 2000); an older offset in the URL shows that range', () => {
    show('#/reports?range=year&o=-26');
    expect(screen.getByTestId('rep-range').textContent).toBe('2000');
    expect((screen.getByTestId('rep-prev') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    show('#/reports?range=year&o=-999999');
    expect(screen.getByTestId('rep-range').textContent).toBe('2000');
    cleanup();
    show('#/reports?range=year&o=-25');
    expect((screen.getByTestId('rep-prev') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a future or garbage offset shows the current range; the print view keeps the offset in its back link', async () => {
    vi.stubGlobal('print', vi.fn());
    show('#/reports?range=month&o=3');
    expect(screen.getByTestId('rep-range').textContent).toBe('November 2026');
    cleanup();
    location.hash = '#/reports/print?range=month&o=-2';
    render(<ReportPrint engine={data().engine} session={sess()} />);
    expect(screen.getByRole('link', { name: /Back to reports/ }).getAttribute('href')).toBe('#/reports?range=month&o=-2');
    expect(document.body.textContent).toContain('September 2026');
  });

  it('Excel export covers the scope spaces for the range; ephemeral mode asks first', async () => {
    chooseMode('ephemeral');
    setScope({ kind: 'space', spaceId: 'p' });
    show('#/reports?range=month');
    fireEvent.click(screen.getByRole('button', { name: 'Export Excel' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('not encrypted');
    expect(downloads.calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Download anyway' }));
    await waitFor(() => expect(downloads.calls).toHaveLength(1));
    expect(downloads.calls[0].name).toBe('finance-report-2026-11-01_2026-11-30.xlsx');
  });

  it('Excel export on a trusted device downloads right away', async () => {
    chooseMode('trusted');
    show('#/reports');
    fireEvent.click(screen.getByRole('button', { name: 'Export Excel' }));
    await waitFor(() => expect(downloads.calls).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('an empty vault renders without NaN', () => {
    const { engine } = fakeEngine({ e: [metaEv({ id: 'e', name: 'Empty', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: [A] })] });
    show('#/reports?range=year', engine, sess(['e']));
    expect(document.body.textContent).not.toContain('NaN');
    expect(screen.getByTestId('rep-cats').textContent).toContain('No expenses in this range.');
  });

  it('print view: same figures without the app frame, prints once', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    setScope({ kind: 'space', spaceId: 'p' });
    location.hash = '#/reports/print?range=month';
    render(<ReportPrint engine={data().engine} session={sess()} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Financial report');
    expect(screen.getByTestId('stat-expense').textContent).toContain('1.050,00 €');
    expect(screen.getByRole('link', { name: 'Back to reports' }).getAttribute('href')).toBe('#/reports?range=month');
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 400));
    expect(print).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe('Excel export of a report', () => {
  it('several spaces: a Space column, only the range\'s transactions', async () => {
    const { engine } = data();
    const spaces = ['p', 's'].map((id) => ({ name: engine.state(id).meta!.name, state: engine.state(id) }));
    const range = { from: '2026-11-01', to: '2026-11-30' };
    const blob = await exportExcelSpaces(spaces, [{ key: '2026-11-01 – 2026-11-30', start: range.from, end: range.to }], range, 'en');
    const sheets = await readExcelFile(Buffer.from(await blob.arrayBuffer()));
    expect(sheets.map((x) => x.sheet)).toEqual(['Summary', 'Transactions']);
    expect(sheets[0].data[0]).toEqual(['Space', 'Category', 'Currency', '2026-11-01 – 2026-11-30']);
    expect(sheets[0].data.find((r) => r[0] === 'Personal' && r[1] === 'Groceries')![3]).toBe(450);
    const tx = sheets[1].data;
    expect(tx[0][0]).toBe('Space');
    expect(tx.slice(1).every((r) => String(r[1]) >= '2026-11-01' && String(r[1]) <= '2026-11-30')).toBe(true);
    expect(tx.filter((r) => r[0] === 'Shared')).toHaveLength(1);
    expect(tx).toHaveLength(1 + 5 + 1); // p: 4 tx + 1 transfer in November; s: 1
  });

  it('an income without a category is listed as Income, not Uncategorized', async () => {
    const { engine } = data();
    const range = { from: '2026-11-01', to: '2026-11-30' };
    const blob = await exportExcelSpaces([{ name: 'Personal', state: engine.state('p') }], [{ key: 'k', start: range.from, end: range.to }], range, 'en');
    const tx = (await readExcelFile(Buffer.from(await blob.arrayBuffer())))[1].data;
    const incomes = tx.filter((r) => r.includes('Income'));
    expect(incomes.length).toBeGreaterThan(0);
    expect(incomes.every((r) => !r.includes('Uncategorized'))).toBe(true);
  });

  it('an author who is not a member is written as "Others", never as a raw id (both languages)', async () => {
    const { engine } = data();
    const range = { from: '2026-11-01', to: '2026-11-30' };
    for (const [lang, label] of [['en', 'Others'], ['tr', 'Diğerleri']] as const) {
      const blob = await exportExcelSpaces([{ name: 'Personal', state: engine.state('p') }], [{ key: 'k', start: range.from, end: range.to }], range, lang);
      const tx = (await readExcelFile(Buffer.from(await blob.arrayBuffer())))[1].data;
      expect(tx.some((r) => r.includes('gone'))).toBe(false);
      expect(tx.find((r) => r[0] === '2026-11-12')![6]).toBe(label);
      expect(tx.find((r) => r[0] === '2026-11-05')![6]).toBe('User A');
    }
  });

  it('one space: the usual columns', async () => {
    const { engine } = data();
    const range = { from: '2026-10-01', to: '2026-10-31' };
    const blob = await exportExcelSpaces([{ name: 'Personal', state: engine.state('p') }], [{ key: '2026-10', start: range.from, end: range.to }], range, 'en');
    const sheets = await readExcelFile(Buffer.from(await blob.arrayBuffer()));
    expect(sheets[1].data[0][0]).toBe('Date');
    expect(sheets[1].data).toHaveLength(1 + 2);
  });
});

describe('LineCompare', () => {
  it('zero, missing and invalid values draw without NaN; legend and table name both series', () => {
    const data = [
      { label: 'Jan', a: 0, b: 0 },
      { label: 'Feb', a: Number.NaN, b: -5 },
      { label: 'Mar', a: null, b: 100 },
    ];
    const { container } = render(<LineCompare data={data} names={{ a: '2026', b: '2025' }} metric="Expenses" currency="EUR" format={DEFAULT_FORMAT} />);
    expect(container.innerHTML).not.toContain('NaN');
    expect(container.querySelectorAll('.c-pt.a')).toHaveLength(2);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('2025');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Month', '2026', '2025']);
  });
});

describe('print view: print at most once per mount', () => {
  it('re-renders (new data, new hash) do not print again', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const { engine } = data();
    location.hash = '#/reports/print?range=month';
    const s = sess();
    const { rerender } = render(<ReportPrint engine={engine} session={s} />);
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    await act(async () => {
      await engine.record('p', put('tx', 'late', { kind: 'expense', date: '2026-11-20', amount: 100, currency: 'EUR', enteredBy: 'u1' }));
    });
    location.hash = '#/reports/print?range=year';
    await settle();
    rerender(<ReportPrint engine={engine} session={{ ...s }} />);
    await new Promise((r) => setTimeout(r, 400));
    expect(print).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe('print route in the app', () => {
  it('#/reports/print renders without the shell and calls print', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const remote = new MemoryRemote();
    setRemoteFactoryForTests(() => remote);
    const { session } = await createVault({
      remote, owner: 'owner1', repo: 'repo1', token: 'tok-1', adminName: 'User A', password: 'correct horse battery',
      firstSpace: { name: 'Space 1', currency: 'EUR', periodStartDay: 1 },
    });
    chooseMode('trusted');
    await startSession(session);
    location.hash = '#/reports/print?range=month';
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Financial report' })).toBeTruthy();
    expect(document.querySelector('.shell')).toBeNull();
    expect(document.querySelector('nav')).toBeNull();
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    vi.unstubAllGlobals();
  });
});
