// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTheme, initTheme, setTheme } from '../../src/ui/theme';
import { chooseMode, deviceCache, resetStoreForTests } from '../../src/ui/store';

beforeEach(async () => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  localStorage.clear();
  resetStoreForTests();
  chooseMode('ephemeral');
  await setTheme('light');
  resetStoreForTests();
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
});
