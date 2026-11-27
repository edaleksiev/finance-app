// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Shell } from '../../src/ui/shell/Shell';
import { Categories } from '../../src/ui/screens/Categories';
import { Currency } from '../../src/ui/screens/Currency';
import { Debts } from '../../src/ui/screens/Debts';
import { Recurring } from '../../src/ui/screens/Recurring';
import { breakpointOf } from '../../src/ui/hooks';
import { parseRoute } from '../../src/ui/router';
import { resetSidebarForTests } from '../../src/ui/hooks';
import { chooseMode, deviceCache, getState, resetStoreForTests, setScope, syncScopeFromDevice } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import type { ScreenSession } from '../../src/ui/ctx';
import { fakeEngine, metaEv } from './fake';

const A = [{ userId: 'u1', displayName: 'User A' }];
const AB = [...A, { userId: 'u2', displayName: 'User B' }];

const data = () =>
  fakeEngine({
    adm: [metaEv({ id: 'adm', name: 'Admin', kind: 'admin', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A })],
    p: [metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 26, members: A })],
    sh: [metaEv({ id: 'sh', name: 'Shared space', kind: 'shared', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: AB })],
    fx: [metaEv({ id: 'fx', name: 'Second currency', currencies: ['EUR', 'TRY'], baseCurrency: 'EUR', periodStartDay: 26, members: A })],
  });

const admin = (): ScreenSession => ({ userId: 'u1', keyring: { spaceIds: () => ['adm', 'p', 'sh', 'fx'] }, keyFile: { adminSpaceId: 'adm' } });
const member = (): ScreenSession => ({ userId: 'u2', keyring: { spaceIds: () => ['sh'] }, keyFile: {} });

function width(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
  window.dispatchEvent(new Event('resize'));
}

function shell(session: ScreenSession = admin()) {
  const { engine } = data();
  return render(
    <Shell title="Page" engine={engine} session={session}>
      <p>content</p>
    </Shell>,
  );
}

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  localStorage.clear();
  setLang('en');
  resetStoreForTests();
  resetSidebarForTests();
  location.hash = '#/dashboard';
  width(1440);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('breakpoints', () => {
  it('phone < 700, tablet 700–1099, desktop >= 1100', () => {
    expect(breakpointOf(390)).toBe('phone');
    expect(breakpointOf(699)).toBe('phone');
    expect(breakpointOf(700)).toBe('tablet');
    expect(breakpointOf(1099)).toBe('tablet');
    expect(breakpointOf(1100)).toBe('desktop');
  });
});

describe('Shell layout', () => {
  it('desktop: sidebar with grouped navigation, no bottom tabs', () => {
    shell();
    const side = screen.getByRole('navigation', { name: 'Main menu' });
    for (const g of ['Overview', 'Financial', 'Management']) expect(within(side).getByText(g)).toBeTruthy();
    for (const n of ['Dashboard', 'Transactions', 'Calendar', 'Reports', 'Loans & installments', 'Recurring payments', 'Family & spaces', 'Categories', 'Settings'])
      expect(within(side).getByText(n)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
    expect(screen.getByText('content')).toBeTruthy();
  });

  it('marks the active item', () => {
    location.hash = '#/calendar';
    shell();
    const side = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(side).getByRole('link', { name: 'Calendar' }).getAttribute('aria-current')).toBe('page');
    expect(within(side).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBeNull();
  });

  it('phone: bottom tabs, no sidebar; content is padded above the tab bar', () => {
    width(390);
    shell();
    const tabs = screen.getByRole('navigation', { name: 'Tabs' });
    expect(within(tabs).getByRole('link', { name: 'Dashboard' })).toBeTruthy();
    expect(within(tabs).getByRole('link', { name: 'Transactions' })).toBeTruthy();
    expect(within(tabs).getByRole('link', { name: 'Calendar' })).toBeTruthy();
    expect(within(tabs).getByRole('button', { name: 'Add transaction' })).toBeTruthy();
    expect(within(tabs).getByRole('button', { name: 'More' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Main menu' })).toBeNull();
    expect(document.querySelector('.shell')!.classList.contains('bp-phone')).toBe(true);
    // jsdom applies no CSS: check the phone rules directly
    const css = readFileSync('src/ui/styles/shell.css', 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.tabbar \{[^}]*height: calc\(var\(--tabbar-h\) \+ env\(safe-area-inset-bottom\)\)/);
    expect(css).toMatch(/\.bp-phone \.shell-main \{[^}]*padding-bottom: calc\(var\(--tabbar-h\) \+ env\(safe-area-inset-bottom\) \+ 24px\)/);
  });

  it('phone: More opens a sheet with the remaining items and Lock', () => {
    width(390);
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'More' });
    for (const n of ['Reports', 'Loans & installments', 'Recurring payments', 'Currency', 'Family & spaces', 'Categories', 'Settings', 'Lock'])
      expect(within(sheet).getByText(n)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Lock' }));
    expect(location.hash).toBe('#/lock');
  });

  it('tablet: sidebar collapses to an icon rail and expands from the top bar', () => {
    width(1024);
    shell();
    const side = screen.getByRole('navigation', { name: 'Main menu' });
    const toggle = screen.getByRole('button', { name: 'Menu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(side.closest('.sidebar')!.classList.contains('rail')).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(side.closest('.sidebar')!.classList.contains('rail')).toBe(false);
  });

  it('switches markup when the window is resized', () => {
    shell();
    expect(screen.queryByRole('navigation', { name: 'Tabs' })).toBeNull();
    act(() => width(390));
    expect(screen.getByRole('navigation', { name: 'Tabs' })).toBeTruthy();
  });
});

describe('Shell accessibility', () => {
  it('content is the main landmark and the page title is the only h1', () => {
    shell();
    expect(screen.getByRole('main').textContent).toContain('content');
    expect(screen.getAllByRole('main')).toHaveLength(1);
    const h1 = screen.getAllByRole('heading', { level: 1 });
    expect(h1.map((h) => h.textContent)).toEqual(['Page']);
  });

  it('phone: More reports its sheet state; the active tab is the current page', () => {
    width(390);
    shell();
    const tabs = screen.getByRole('navigation', { name: 'Tabs' });
    const more = within(tabs).getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(within(tabs).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
    expect(within(tabs).getByRole('link', { name: 'Transactions' }).getAttribute('aria-current')).toBeNull();
  });

  it('phone: the More tab is the current page on #/more', () => {
    width(390);
    location.hash = '#/more';
    shell();
    const tabs = screen.getByRole('navigation', { name: 'Tabs' });
    expect(within(tabs).getByRole('button', { name: 'More' }).getAttribute('aria-current')).toBe('page');
  });

  it('tablet: the rail toggle controls the sidebar', () => {
    width(1024);
    shell();
    const id = screen.getByRole('button', { name: 'Menu' }).getAttribute('aria-controls');
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)!.classList.contains('sidebar')).toBe(true);
  });

  it('content fills the width: fluid side padding, no centred max-width', () => {
    const shellCss = readFileSync('src/ui/styles/shell.css', 'utf8').replace(/\s+/g, ' ');
    expect(shellCss).toMatch(/--page-pad: clamp\(16px, 2\.5vw, 40px\)/);
    expect(shellCss).toMatch(/\.shell-main \{[^}]*padding-left: max\(var\(--page-pad\), env\(safe-area-inset-left\)\)/);
    for (const f of ['shell.css', 'kit.css', 'screens.css']) {
      const css = readFileSync(`src/ui/styles/${f}`, 'utf8').replace(/\s+/g, ' ');
      expect(css, f).not.toMatch(/\.(shell-main|dash)[^{]*\{[^}]*max-width/);
    }
  });

  it('small labels use the muted token, never a hard-coded grey', () => {
    const css = readFileSync('src/ui/styles/shell.css', 'utf8').replace(/\s+/g, ' ');
    expect(css).not.toMatch(/#6f7f94/i);
    expect(css).toMatch(/\.nav-group-label \{[^}]*color: var\(--muted\)/);
    expect(css).toMatch(/\.shell \.tab \{[^}]*color: var\(--muted\)/);
  });
});

describe('Scope picker', () => {
  const options = () => [...(screen.getByLabelText('View finances for') as HTMLSelectElement).options].map((o) => o.textContent);

  it('admin: All plus every held space except the admin space', () => {
    shell();
    expect(options()).toEqual(['All', 'Personal', 'Shared space', 'Second currency']);
  });

  it('member: only the spaces the member holds', () => {
    shell(member());
    expect(options()).toEqual(['All', 'Shared space']);
  });

  it('choosing a space sets the scope', () => {
    shell();
    fireEvent.change(screen.getByLabelText('View finances for'), { target: { value: 'sh' } });
    expect(getState().scope).toEqual({ kind: 'space', spaceId: 'sh' });
  });

  it('a stored scope pointing to a space the user does not hold falls back to All', async () => {
    chooseMode('trusted');
    await deviceCache()!.set('ui:scope', { kind: 'space', spaceId: 'p' });
    await syncScopeFromDevice();
    expect(getState().scope).toEqual({ kind: 'space', spaceId: 'p' });
    shell(member());
    expect((screen.getByLabelText('View finances for') as HTMLSelectElement).value).toBe('all');
    expect(screen.queryByText('Personal')).toBeNull();
  });

  it('trusted mode persists ui:scope; ephemeral mode stores nothing', async () => {
    chooseMode('trusted');
    setScope({ kind: 'space', spaceId: 'sh' });
    await waitFor(async () => expect(await deviceCache()!.get('ui:scope')).toEqual({ kind: 'space', spaceId: 'sh' }));

    resetStoreForTests();
    chooseMode('ephemeral');
    const spies = [vi.spyOn(indexedDB, 'open'), vi.spyOn(Storage.prototype, 'setItem')];
    setScope({ kind: 'space', spaceId: 'sh' });
    await syncScopeFromDevice();
    expect(getState().scope).toEqual({ kind: 'space', spaceId: 'sh' });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('Navigation targets', () => {
  it('Currency is hidden when the scope space has one currency, shown with two', () => {
    setScope({ kind: 'space', spaceId: 'p' });
    const { unmount } = shell();
    expect(screen.queryByText('Currency')).toBeNull();
    unmount();
    setScope({ kind: 'space', spaceId: 'fx' });
    shell();
    expect(screen.getByRole('link', { name: 'Currency' }).getAttribute('href')).toBe('#/s/fx/currency');
  });

  it('per-space items link to the scope space', () => {
    setScope({ kind: 'space', spaceId: 'sh' });
    shell();
    expect(screen.getByRole('link', { name: 'Recurring payments' }).getAttribute('href')).toBe('#/s/sh/recurring');
    expect(screen.getByRole('link', { name: 'Loans & installments' }).getAttribute('href')).toBe('#/s/sh/debts');
    expect(screen.getByRole('link', { name: 'Categories' }).getAttribute('href')).toBe('#/s/sh/categories');
  });

  it('in All, a per-space item asks which space', () => {
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Recurring payments' }));
    const dlg = screen.getByRole('dialog', { name: 'Choose a space' });
    expect(within(dlg).queryByText('Admin')).toBeNull();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shared space' }));
    expect(location.hash).toBe('#/s/sh/recurring');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('member in All with one space links directly; no Family & spaces', () => {
    shell(member());
    expect(screen.getByRole('link', { name: 'Recurring payments' }).getAttribute('href')).toBe('#/s/sh/recurring');
    expect(screen.queryByText('Family & spaces')).toBeNull();
  });

  it('the "+" tab opens the add form (on the transactions page, any scope)', () => {
    width(390);
    setScope({ kind: 'space', spaceId: 'sh' });
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(location.hash).toBe('#/transactions?add=1');
    cleanup();
    location.hash = '#/dashboard';
    setScope({ kind: 'all' });
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(location.hash).toBe('#/transactions?add=1');
    expect(screen.queryByRole('dialog', { name: 'Choose a space' })).toBeNull();
  });

  it('profile menu: Lock, Settings and the language switch', () => {
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    const menu = screen.getByRole('group', { name: 'Profile' });
    expect(within(menu).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('#/settings');
    expect(within(menu).getByLabelText('Language')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('button', { name: 'Lock' }));
    expect(location.hash).toBe('#/lock');
  });
});

describe('routes', () => {
  it('parses the new top-level routes and keeps the per-space ones', () => {
    expect(parseRoute('#/dashboard')).toMatchObject({ name: 'dashboard', params: {} });
    for (const r of ['transactions', 'calendar', 'reports', 'more']) expect(parseRoute(`#/${r}`).name).toBe(r);
    expect(parseRoute('#/reports/print').name).toBe('reportsPrint');
    expect(parseRoute('#/s/s1')).toMatchObject({ name: 'dashboard', params: { spaceId: 's1' } });
    expect(parseRoute('#/s/s1/debts').name).toBe('debts');
  });
});

describe('Scope on per-space pages', () => {
  const pick = (v: string) => fireEvent.change(screen.getByLabelText('View finances for'), { target: { value: v } });

  it('choosing another space opens the same page for that space', () => {
    for (const page of ['debts', 'recurring', 'currency', 'categories']) {
      location.hash = `#/s/sh/${page}`;
      const { unmount } = shell();
      pick('p');
      expect(location.hash).toBe(`#/s/p/${page}`);
      expect(getState().scope).toEqual({ kind: 'space', spaceId: 'p' });
      unmount();
    }
  });

  it('choosing All goes to the dashboard (a loan detail too)', () => {
    setScope({ kind: 'space', spaceId: 'sh' });
    location.hash = '#/s/sh/debts?id=d1';
    shell();
    pick('all');
    expect(location.hash).toBe('#/dashboard');
    expect(getState().scope).toEqual({ kind: 'all' });
  });

  it('on the overview pages the picker only changes the scope', () => {
    location.hash = '#/reports?range=year';
    shell();
    pick('sh');
    expect(location.hash).toBe('#/reports?range=year');
    expect(getState().scope).toEqual({ kind: 'space', spaceId: 'sh' });
  });

  it('a member cannot reach a space they do not hold through the picker', () => {
    location.hash = '#/s/sh/recurring';
    shell(member());
    pick('p'); // not an option for the member: ignored
    expect(location.hash).not.toContain('/s/p/');
    expect(getState().scope).toEqual({ kind: 'all' });
  });

  it('picking a space in the chooser also sets the scope', () => {
    shell();
    fireEvent.click(screen.getByRole('button', { name: 'Loans & installments' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Choose a space' })).getByRole('button', { name: 'Personal' }));
    expect(location.hash).toBe('#/s/p/debts');
    expect(getState().scope).toEqual({ kind: 'space', spaceId: 'p' });
  });

  it('"Back to dashboard" links go to the dashboard', () => {
    const { engine } = data();
    const s = admin();
    for (const el of [
      <Categories spaceId="sh" engine={engine} session={s} />,
      <Currency spaceId="fx" engine={engine} session={s} />,
      <Recurring spaceId="sh" engine={engine} session={s} />,
      <Debts spaceId="sh" engine={engine} session={s} />,
    ]) {
      const { unmount } = render(el);
      expect(screen.getByRole('link', { name: 'Back to dashboard' }).getAttribute('href')).toBe('#/dashboard');
      unmount();
    }
  });
});

describe('Skip link and style tokens', () => {
  it('"Skip to content" is the first focusable element and moves focus to the main content', () => {
    for (const w of [390, 820, 1440]) {
      width(w);
      location.hash = '#/dashboard';
      const { container, unmount } = shell();
      const first = container.querySelector<HTMLElement>('a[href], button, select, input, [tabindex]:not([tabindex="-1"])')!;
      expect(first.textContent).toBe('Skip to content');
      expect(first.getAttribute('href')).toBe('#main');
      const main = screen.getByRole('main');
      expect(main.id).toBe('main');
      fireEvent.click(first);
      expect(document.activeElement).toBe(main);
      expect(location.hash).toBe('#/dashboard'); // the hash router is not disturbed
      unmount();
    }
    setLang('tr');
    shell();
    expect(screen.getByRole('link', { name: 'İçeriğe geç' })).toBeTruthy();
  });

  it('the skip link is hidden until focused', () => {
    const css = readFileSync('src/ui/styles/shell.css', 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.skip-link \{[^}]*position: absolute/);
    expect(css).toMatch(/\.skip-link:focus(-visible)? \{/);
  });

  it('no legacy colour aliases: real tokens only', () => {
    for (const f of ['tokens.css', 'base.css', 'kit.css', 'shell.css', 'screens.css', 'print.css']) {
      const css = readFileSync(`src/ui/styles/${f}`, 'utf8');
      expect(css, f).not.toMatch(/--fg\b|--accent\b(?!-)/);
    }
  });
});
