// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTheme, initTheme, resetThemeForTests, setTheme, syncThemeFromDevice } from '../../src/ui/theme';
import { chooseMode, deviceCache, getState, resetStoreForTests } from '../../src/ui/store';

beforeEach(async () => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  localStorage.clear();
  resetStoreForTests();
  resetThemeForTests();
  document.documentElement.removeAttribute('data-theme');
});
afterEach(() => vi.restoreAllMocks());

describe('theme', () => {
  it('defaults to light and applies data-theme', async () => {
    await initTheme();
    expect(getTheme()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('setTheme(dark) applies data-theme', async () => {
    chooseMode('trusted');
    await setTheme('dark');
    expect(getTheme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('trusted mode persists ui:theme and initTheme restores it', async () => {
    chooseMode('trusted');
    await setTheme('dark');
    expect(await deviceCache()!.get('ui:theme')).toBe('dark');
    await setTheme('light');
    document.documentElement.removeAttribute('data-theme');
    await setTheme('dark');
    document.documentElement.removeAttribute('data-theme');
    await initTheme();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('ephemeral mode performs zero storage calls', async () => {
    chooseMode('ephemeral');
    const spies = [
      vi.spyOn(indexedDB, 'open'),
      vi.spyOn(indexedDB, 'deleteDatabase'),
      vi.spyOn(Storage.prototype, 'setItem'),
      vi.spyOn(Storage.prototype, 'getItem'),
    ];
    await setTheme('dark');
    await initTheme();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(getTheme()).toBe('dark');
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('ignores a malformed stored value', async () => {
    chooseMode('trusted');
    await deviceCache()!.set('ui:theme', 'purple');
    await initTheme();
    expect(getTheme()).toBe('light');
  });

  it('touches no storage before the device mode is chosen', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    expect(getState().configured).toBe(false);
    await initTheme();
    await setTheme('dark');
    await syncThemeFromDevice();
    expect(open).not.toHaveBeenCalled();
    expect(getTheme()).toBe('dark');
  });

  it('choosing trusted mode re-reads the stored theme', async () => {
    const seed = new IDBFactory();
    (globalThis as { indexedDB: IDBFactory }).indexedDB = seed;
    const { IdbCache } = await import('../../src/storage/cache');
    await new IdbCache().set('ui:theme', 'dark');
    resetStoreForTests();
    await initTheme(); // not configured: stays light, reads nothing
    expect(getTheme()).toBe('light');
    chooseMode('trusted');
    await syncThemeFromDevice();
    expect(getTheme()).toBe('dark');
  });

  it('setTheme before initTheme resolves wins', async () => {
    chooseMode('trusted');
    await deviceCache()!.set('ui:theme', 'dark');
    const p = initTheme();
    await setTheme('light');
    await p;
    expect(getTheme()).toBe('light');
  });
});
