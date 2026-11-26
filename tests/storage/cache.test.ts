// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { IdbCache, MemoryCache, makeCache } from '../../src/storage/cache';
import {
  loadDeviceSettings,
  saveDeviceSettings,
  ephemeralSettings,
  wipeDevice,
  type DeviceSettings,
} from '../../src/storage/deviceSettings';
import { DEFAULT_FORMAT } from '../../src/core/money';

const trusted = (): DeviceSettings => ({
  mode: 'trusted',
  lang: 'en',
  deviceId: 'dev1',
  numberFormat: DEFAULT_FORMAT,
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('caches', () => {
  for (const [name, make] of [
    ['IdbCache', () => new IdbCache('t-' + Math.random())],
    ['MemoryCache', () => new MemoryCache()],
  ] as const) {
    it(`${name} round-trips, prefix keys sorted, del, clear`, async () => {
      const c = make();
      expect(await c.get('x')).toBeUndefined();
      await c.set('b/2', { a: [1, 2] });
      await c.set('b/1', 'one');
      await c.set('c/1', 3);
      expect(await c.get('b/2')).toEqual({ a: [1, 2] });
      expect(await c.keys('b/')).toEqual(['b/1', 'b/2']);
      expect(await c.keys()).toEqual(['b/1', 'b/2', 'c/1']);
      await c.del('b/1');
      expect(await c.get('b/1')).toBeUndefined();
      await c.clear();
      expect(await c.keys()).toEqual([]);
    });
  }

  it('IdbCache rejects with storage-unavailable when open fails', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('nope');
    });
    await expect(new IdbCache('x').get('k')).rejects.toThrow('storage-unavailable');
  });

  it('makeCache picks implementation by mode', () => {
    expect(makeCache('ephemeral')).toBeInstanceOf(MemoryCache);
    expect(makeCache('trusted')).toBeInstanceOf(IdbCache);
  });
});

describe('device settings', () => {
  it('save/load round-trip for trusted', () => {
    saveDeviceSettings(trusted());
    expect(loadDeviceSettings()).toEqual(trusted());
  });

  it('returns null when absent or malformed', () => {
    expect(loadDeviceSettings()).toBeNull();
    for (const bad of [
      'not json',
      '{}',
      JSON.stringify({ ...trusted(), mode: 'x' }),
      JSON.stringify({ ...trusted(), lang: 'de' }),
      JSON.stringify({ ...trusted(), deviceId: '' }),
      JSON.stringify({ ...trusted(), numberFormat: { decimal: 'x', group: '.' } }),
    ]) {
      localStorage.setItem('app.device', bad);
      expect(loadDeviceSettings()).toBeNull();
    }
  });

  it('survives localStorage throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadDeviceSettings()).toBeNull();
  });

  it('ephemeralSettings gives fresh ids', () => {
    const a = ephemeralSettings('tr');
    expect(a.mode).toBe('ephemeral');
    expect(a.lang).toBe('tr');
    expect(a.deviceId).not.toBe(ephemeralSettings('tr').deviceId);
  });
});

describe('ephemeral guard: no storage side effects', () => {
  it('touches no persistent browser API', async () => {
    const nav = navigator as unknown as { serviceWorker?: { register: unknown } };
    if (!nav.serviceWorker) {
      Object.defineProperty(navigator, 'serviceWorker', {
        value: { register: async () => ({}), getRegistrations: async () => [] },
        configurable: true,
      });
    }
    const g = globalThis as unknown as { caches?: { open: unknown } };
    if (!g.caches) {
      Object.defineProperty(globalThis, 'caches', {
        value: { open: async () => ({}), keys: async () => [], delete: async () => true },
        configurable: true,
      });
    }
    const spies = [
      vi.spyOn(indexedDB, 'open'),
      vi.spyOn(indexedDB, 'deleteDatabase'),
      vi.spyOn(Storage.prototype, 'setItem'),
      vi.spyOn(Storage.prototype, 'getItem'),
      vi.spyOn(navigator.serviceWorker, 'register' as never),
      vi.spyOn(globalThis.caches, 'open' as never),
    ];
    const cookieSet = vi.fn();
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!;
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => '',
      set: cookieSet,
    });

    try {
      const s = ephemeralSettings('en');
      saveDeviceSettings({ ...s, mode: 'ephemeral' });
      const c = makeCache('ephemeral');
      await c.set('k', 1);
      expect(await c.get('k')).toBe(1);
      expect(await c.keys('')).toEqual(['k']);
      await c.del('k');
      await c.clear();
    } finally {
      delete (document as unknown as Record<string, unknown>).cookie;
      void desc;
    }
    for (const sp of spies) expect(sp).not.toHaveBeenCalled();
    expect(cookieSet).not.toHaveBeenCalled();
  });
});

describe('wipeDevice', () => {
  it('empties idb, localStorage, service workers and Cache Storage', async () => {
    const cache = new IdbCache();
    await cache.set('k', 1);
    saveDeviceSettings(trusted());
    const unregister = vi.fn(async () => true);
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistrations: async () => [{ unregister }, { unregister }] },
      configurable: true,
    });
    const del = vi.fn(async () => true);
    Object.defineProperty(globalThis, 'caches', {
      value: { keys: async () => ['a', 'b'], delete: del },
      configurable: true,
    });
    await wipeDevice();
    expect(localStorage.getItem('app.device')).toBeNull();
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(del).toHaveBeenCalledTimes(2);
    expect(await new IdbCache().keys()).toEqual([]);
  });

  it('all-success reports ok', async () => {
    saveDeviceSettings(trusted());
    expect(await wipeDevice()).toEqual({ ok: true, failed: [] });
  });

  function fakeDelete(drive: (r: Record<string, any>) => void) {
    vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation((() => {
      const r: Record<string, any> = {};
      setTimeout(() => drive(r), 0);
      return r;
    }) as never);
  }

  it('failing idb step reports it but other steps still run', async () => {
    saveDeviceSettings(trusted());
    fakeDelete((r) => r.onerror?.());
    const unregister = vi.fn(async () => true);
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { getRegistrations: async () => [{ unregister }] },
      configurable: true,
    });
    const del = vi.fn(async () => true);
    Object.defineProperty(globalThis, 'caches', {
      value: { keys: async () => ['a'], delete: del },
      configurable: true,
    });
    const res = await wipeDevice();
    expect(res.ok).toBe(false);
    expect(res.failed).toEqual(['indexedDB']);
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('app.device')).toBeNull();
  });

  it('blocked then success resolves ok', async () => {
    fakeDelete((r) => {
      r.onblocked?.();
      setTimeout(() => r.onsuccess?.(), 5);
    });
    expect((await wipeDevice()).ok).toBe(true);
  });

  it('blocked forever fails after the timeout', async () => {
    vi.useFakeTimers();
    try {
      fakeDelete((r) => r.onblocked?.());
      const p = wipeDevice();
      await vi.advanceTimersByTimeAsync(10_001);
      const res = await p;
      expect(res.ok).toBe(false);
      expect(res.failed).toContain('indexedDB');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a failing service worker step and continues', async () => {
    saveDeviceSettings(trusted());
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        getRegistrations: async () => {
          throw new Error('y');
        },
      },
      configurable: true,
    });
    const res = await wipeDevice();
    expect(res.failed).toEqual(['serviceWorker']);
    expect(localStorage.getItem('app.device')).toBeNull();
  });
});
