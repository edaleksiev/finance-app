// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { Shell } from '../../src/ui/shell/Shell';
import { resetSidebarForTests } from '../../src/ui/hooks';
import { getState, lock, refresh, resetStoreForTests, startSession } from '../../src/ui/store';
import { setLang } from '../../src/i18n';
import type { ScreenEngine, ScreenSession } from '../../src/ui/ctx';
import type { SyncStatus } from '../../src/sync/engine';
import { RemoteError } from '../../src/storage/remote';
import type { Session } from '../../src/vault/vault';
import { fakeEngine, metaEv } from './fake';

const A = [{ userId: 'u1', displayName: 'User A' }];
const session = (): ScreenSession => ({ userId: 'u1', displayName: 'User A', keyring: { spaceIds: () => ['p'] }, keyFile: {} });
const ok = (at: number): SyncStatus => ({ state: 'idle', lastSyncAt: at, pending: 0, damaged: 0 });

function setup(result: () => Promise<SyncStatus>) {
  const { engine } = fakeEngine({ p: [metaEv({ id: 'p', name: 'Personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: A })] });
  const syncOnce = vi.fn(result);
  const e: ScreenEngine = { ...engine, syncOnce };
  const view = render(
    <Shell title="Page" engine={e} session={session()}>
      <p>content</p>
    </Shell>,
  );
  return { syncOnce, view, engine: e };
}

function width(w: number) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
  window.dispatchEvent(new Event('resize'));
}
const AT = new Date(2026, 10, 30, 9, 5).getTime();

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

describe('refresh button', () => {
  it('double click runs one sync; status shows the time', async () => {
    let done!: (s: SyncStatus) => void;
    const { syncOnce } = setup(() => new Promise((r) => (done = r)));
    const btn = screen.getByRole('button', { name: 'Refresh' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(syncOnce).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute('aria-busy')).toBe('true');
    await act(async () => done(ok(AT)));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Updated 09:05'));
    expect(btn.getAttribute('aria-busy')).toBe('false');
    // a new refresh after the first finished syncs again
    fireEvent.click(btn);
    expect(syncOnce).toHaveBeenCalledTimes(2);
  });

  it('offline / failure show the mapped error text, never throw', async () => {
    setup(async () => ({ state: 'offline', error: 'offline', pending: 0, damaged: 0 }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('You are offline'));
  });

  it('a rejecting engine is reported as an error', async () => {
    setup(() => Promise.reject(new Error('boom')));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Something went wrong'));
  });

  it('profile menu shows Last synced after a refresh; time is kept in memory only', async () => {
    setup(async () => ok(AT));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(getState().lastSyncedAt).toBe(AT));
    fireEvent.click(screen.getByRole('button', { name: 'Profile' }));
    expect(screen.getByText('Last synced 09:05')).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });

  it('Turkish uses 24h time', async () => {
    setLang('tr');
    setup(async () => ok(new Date(2026, 10, 30, 21, 7).getTime()));
    fireEvent.click(screen.getByRole('button', { name: 'Yenile' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Güncellendi 21:07'));
  });

  it('refresh() without an engine resolves without throwing', async () => {
    await expect(refresh()).resolves.toBeUndefined();
  });
});

describe('pull to refresh (phone)', () => {
  const pull = (el: Element, dy: number) => {
    fireEvent.touchStart(el, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(el, { touches: [{ clientX: 102, clientY: 100 + dy }] });
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 102, clientY: 100 + dy }] });
  };
  beforeEach(() => {
    width(390);
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  });

  it('over the threshold triggers one sync', async () => {
    const { syncOnce, view } = setup(async () => ok(AT));
    pull(view.container.querySelector('main')!, 120);
    await waitFor(() => expect(syncOnce).toHaveBeenCalledTimes(1));
  });
  it('under the threshold does not', () => {
    const { syncOnce, view } = setup(async () => ok(AT));
    pull(view.container.querySelector('main')!, 40);
    expect(syncOnce).not.toHaveBeenCalled();
  });
  it('not when the page is scrolled down', () => {
    Object.defineProperty(window, 'scrollY', { value: 200, configurable: true });
    const { syncOnce, view } = setup(async () => ok(AT));
    pull(view.container.querySelector('main')!, 120);
    expect(syncOnce).not.toHaveBeenCalled();
  });
  it('not with an overlay open', () => {
    const { syncOnce, view } = setup(async () => ok(AT));
    const d = document.createElement('div');
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-modal', 'true');
    document.body.append(d);
    pull(view.container.querySelector('main')!, 120);
    d.remove();
    expect(syncOnce).not.toHaveBeenCalled();
  });
  it('a mostly horizontal drag does not', () => {
    const { syncOnce, view } = setup(async () => ok(AT));
    const el = view.container.querySelector('main')!;
    fireEvent.touchStart(el, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(el, { touches: [{ clientX: 300, clientY: 190 }] });
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 300, clientY: 190 }] });
    expect(syncOnce).not.toHaveBeenCalled();
  });
  it('mouse gestures never trigger', () => {
    const { syncOnce, view } = setup(async () => ok(AT));
    const el = view.container.querySelector('main')!;
    fireEvent.mouseDown(el, { clientY: 100 });
    fireEvent.mouseMove(el, { clientY: 300 });
    fireEvent.mouseUp(el, { clientY: 300 });
    expect(syncOnce).not.toHaveBeenCalled();
  });
});

describe('stale results', () => {
  it('a manual refresh that finishes after lock() writes nothing', async () => {
    let done!: (s: SyncStatus) => void;
    const e = { syncOnce: () => new Promise<SyncStatus>((r) => (done = r)) };
    const p = refresh(e);
    expect(getState().refreshing).toBe(true);
    lock();
    expect(getState().refreshing).toBe(false);
    done(ok(AT));
    await p;
    expect(getState().refreshMsg).toBeUndefined();
    expect(getState().lastSyncedAt).toBeUndefined();
    expect(getState().refreshing).toBe(false);
  });

  it('a later successful background sync replaces a failed manual refresh message', async () => {
    let offline = true;
    let t = AT;
    vi.spyOn(Date, 'now').mockImplementation(() => (t += 60_000));
    const remote = {
      list: async () => {
        if (offline) throw new RemoteError('offline');
        return [];
      },
      info: async () => ({}),
    };
    const sess = { userId: 'u1', deviceId: 'd1', role: 'member', remote, keyring: { key: () => undefined, spaceIds: () => [] }, keyFile: {} } as unknown as Session;
    await startSession(sess);
    const eng = getState().engine!;
    await eng.syncOnce();
    await refresh();
    expect(getState().refreshMsg).toEqual({ ok: false, key: 'err.offline' });
    offline = false;
    await eng.syncOnce(); // what the interval does
    const m = getState().refreshMsg;
    expect(m && m.ok).toBe(true);
    expect(getState().lastSyncedAt).toBe(eng.status().lastSyncAt);
    lock();
  });
});

describe('pull to refresh ignores form fields', () => {
  it('a drag that starts in an input does not trigger', () => {
    width(390);
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    const { syncOnce, view } = setup(async () => ok(AT));
    const input = document.createElement('input');
    view.container.querySelector('main')!.append(input);
    fireEvent.touchStart(input, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(input, { touches: [{ clientX: 100, clientY: 260 }] });
    fireEvent.touchEnd(input, { changedTouches: [{ clientX: 100, clientY: 260 }] });
    expect(syncOnce).not.toHaveBeenCalled();
  });
});
