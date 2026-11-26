import { describe, it, expect, vi, afterEach } from 'vitest';
import { SyncEngine, type Keyring } from '../../src/sync/engine';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { MemoryCache } from '../../src/storage/cache';
import { generateKey, seal } from '../../src/crypto/aead';
import type { RemoteStore } from '../../src/storage/remote';
import type { DeviceMode } from '../../src/storage/deviceSettings';

const S1 = 'SPACE1';
const S2 = 'SPACE2';

function ring(keys: Record<string, CryptoKey>): Keyring {
  return { key: (id) => keys[id], spaceIds: () => Object.keys(keys) };
}

function clock(start = Date.UTC(2026, 0, 15)) {
  let t = start;
  return { now: () => t, tick: (ms = 1000) => (t += ms) };
}

function engine(
  remote: RemoteStore,
  keyring: Keyring,
  deviceId: string,
  c: { now: () => number },
  extra: { cache?: MemoryCache; mode?: DeviceMode } = {},
) {
  return new SyncEngine({
    remote,
    cache: extra.cache ?? new MemoryCache(),
    keyring,
    deviceId,
    userId: 'U-' + deviceId,
    mode: extra.mode ?? 'trusted',
    now: c.now,
  });
}

const txData = (amount: number, note = 'n') => ({
  id: 'x', kind: 'expense', date: '2026-01-15', amount, currency: 'USD', enteredBy: 'U1', note,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SyncEngine', () => {
  it('A records, syncs; B syncs and sees it', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    const ev = await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    expect(ev.device).toBe('DA');
    expect(ev.user).toBe('U-DA');
    expect(ev.ts).toBe(c.now());
    expect(A.state(S1).tx.T1.amount).toBe(100);
    expect(A.status().pending).toBe(1);
    const st = await A.syncOnce();
    expect(st).toMatchObject({ state: 'idle', pending: 0, lastSyncAt: c.now() });
    expect(st.error).toBeUndefined();
    const files = await remote.list();
    expect(files.map((f) => f.path)).toEqual([`spaces/${S1}/events/DA/2026-01.enc`]);
    await B.syncOnce();
    expect(B.state(S1)).toEqual(A.state(S1));
    expect(B.state(S1).tx.T1.amount).toBe(100);
  });

  it('remote file content is an encrypted envelope bound to its path', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(987654) });
    await A.syncOnce();
    const f = await remote.read(`spaces/${S1}/events/DA/2026-01.enc`);
    expect(f!.text).not.toContain('987654');
    expect(Object.keys(JSON.parse(f!.text)).sort()).toEqual(['ct', 'iv', 'v']);
  });

  it('events go to the file of their UTC month and appends merge with the existing file', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock(Date.UTC(2026, 0, 31, 23, 59));
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.syncOnce();
    c.tick(2 * 60 * 1000);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    c.tick();
    await A.record(S1, { op: 'put', type: 'tx', key: 'T3', data: txData(300) });
    await A.syncOnce();
    const paths = (await remote.list()).map((f) => f.path).sort();
    expect(paths).toEqual([`spaces/${S1}/events/DA/2026-01.enc`, `spaces/${S1}/events/DA/2026-02.enc`]);
    // a fresh engine from the same remote sees all three
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await B.syncOnce();
    expect(Object.keys(B.state(S1).tx).sort()).toEqual(['T1', 'T2', 'T3']);
    // more appends to the same month keep the old events
    c.tick();
    await A.record(S1, { op: 'put', type: 'tx', key: 'T4', data: txData(400) });
    await A.syncOnce();
    const C = engine(remote, ring({ [S1]: k }), 'DC', c);
    await C.syncOnce();
    expect(Object.keys(C.state(S1).tx).sort()).toEqual(['T1', 'T2', 'T3', 'T4']);
  });

  it('concurrent offline edits converge; delete wins over a later patch', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    await A.syncOnce();
    await B.syncOnce();
    expect(B.state(S1)).toEqual(A.state(S1));

    // both go offline
    remote.failNext('offline');
    expect((await A.syncOnce()).state).toBe('offline');
    c.tick();
    await A.record(S1, { op: 'patch', type: 'tx', key: 'T1', data: { note: 'from A' } });
    c.tick();
    await A.record(S1, { op: 'del', type: 'tx', key: 'T2' });
    remote.failNext('offline');
    const bs = await B.syncOnce();
    expect(bs).toMatchObject({ state: 'offline', error: 'offline' });
    c.tick();
    await B.record(S1, { op: 'patch', type: 'tx', key: 'T1', data: { note: 'from B' } });
    c.tick();
    await B.record(S1, { op: 'patch', type: 'tx', key: 'T2', data: { note: 'B patched' } });
    expect(B.status().pending).toBe(2);

    // back online
    await A.syncOnce();
    await B.syncOnce();
    await A.syncOnce();
    expect(A.state(S1)).toEqual(B.state(S1));
    expect(A.state(S1).tx.T2).toBeUndefined();
    expect(A.state(S1).tx.T1.note).toBe('from B');
    expect(A.status().pending).toBe(0);
    expect(B.status().pending).toBe(0);
  });

  it('outbox survives an auth error and pushes after recovery', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    remote.failNext('auth');
    const st = await A.syncOnce();
    expect(st).toMatchObject({ state: 'error', error: 'auth', pending: 1 });
    expect(await remote.list()).toEqual([]);
    const ok = await A.syncOnce();
    expect(ok).toMatchObject({ state: 'idle', pending: 0 });
    expect(ok.error).toBeUndefined();
    expect((await remote.list()).length).toBe(1);
  });

  it('auth error during write (after list) keeps outbox', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    const origWrite = remote.write.bind(remote);
    let calls = 0;
    remote.write = async (...a) => {
      if (calls++ === 0) {
        remote.failNext('rate');
      }
      return origWrite(...a);
    };
    expect(await A.syncOnce()).toMatchObject({ state: 'error', error: 'rate', pending: 1 });
    expect(await A.syncOnce()).toMatchObject({ state: 'idle', pending: 0 });
  });

  it('outbox survives a reload in trusted mode', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const cache = new MemoryCache();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c, { cache });
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.syncOnce();
    await A.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    const A2 = engine(remote, ring({ [S1]: k }), 'DA', c, { cache });
    await A2.load();
    expect(Object.keys(A2.state(S1).tx).sort()).toEqual(['T1', 'T2']);
    expect(A2.status().pending).toBe(1);
    await A2.syncOnce();
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await B.syncOnce();
    expect(Object.keys(B.state(S1).tx).sort()).toEqual(['T1', 'T2']);
  });

  it('public-repo stops sync and pushes nothing', async () => {
    vi.useFakeTimers();
    const remote = new MemoryRemote({ isPrivate: false });
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    const writes = vi.spyOn(remote, 'write');
    const lists = vi.spyOn(remote, 'list');
    A.start(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(A.status()).toMatchObject({ state: 'error', error: 'public-repo', pending: 1 });
    const n = lists.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(lists.mock.calls.length).toBe(n);
    expect(writes).not.toHaveBeenCalled();
    expect(A.status().error).toBe('public-repo');
    A.stop();
  });

  it('start runs immediately and then every interval; stop clears it', async () => {
    vi.useFakeTimers();
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    const lists = vi.spyOn(remote, 'list');
    A.start(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(lists).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lists).toHaveBeenCalledTimes(2);
    A.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lists).toHaveBeenCalledTimes(2);
  });

  it('never reads files of spaces without a key', async () => {
    const remote = new MemoryRemote();
    const k1 = await generateKey();
    const k2 = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k1, [S2]: k2 }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.record(S2, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    await A.syncOnce();
    const B = engine(remote, ring({ [S1]: k1 }), 'DB', c);
    const reads = vi.spyOn(remote, 'read');
    await B.syncOnce();
    expect(reads.mock.calls.length).toBeGreaterThan(0);
    for (const [p] of reads.mock.calls) expect(p.startsWith(`spaces/${S2}/`)).toBe(false);
    expect(B.state(S1).tx.T1).toBeDefined();
    expect(B.state(S2)).toEqual({ category: {}, tx: {}, transfer: {}, exchange: {}, debt: {}, recurring: {}, user: {}, invite: {} });
    await expect(B.record(S2, { op: 'put', type: 'tx', key: 'T3', data: txData(1) })).rejects.toThrow();
  });

  it('trusted-mode cache holds no plaintext amount', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const cache = new MemoryCache();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c, { cache });
    const cacheB = new MemoryCache();
    const B = engine(remote, ring({ [S1]: k }), 'DB', c, { cache: cacheB });
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(987654, 'secret-note') });
    const dump = async (m: MemoryCache) => {
      const out: Record<string, unknown> = {};
      for (const key of await m.keys()) out[key] = await m.get(key);
      return JSON.stringify(out);
    };
    // pending (outbox) state
    let s = await dump(cache);
    expect(s).toContain('outbox:');
    expect(s).not.toContain('987654');
    expect(s).not.toContain('secret-note');
    await A.syncOnce();
    await B.syncOnce();
    for (const m of [cache, cacheB]) {
      s = await dump(m);
      expect(s).toContain('file:spaces/');
      expect(s).not.toContain('987654');
      expect(s).not.toContain('secret-note');
    }
    expect(B.state(S1).tx.T1.amount).toBe(987654);
  });

  it('a file that fails to decrypt is skipped and reported; others still load', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.syncOnce();
    // a file sealed with the right key but for another path (swapped) → DecryptError
    const bad = await seal(k, [], `spaces/${S1}/events/OTHER/2026-01.enc`);
    await remote.write(`spaces/${S1}/events/DX/2026-01.enc`, JSON.stringify(bad));
    await remote.write(`spaces/${S1}/events/DY/2026-01.enc`, 'not json');
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    const st = await B.syncOnce();
    expect(st).toMatchObject({ state: 'error', error: 'other' });
    expect(B.state(S1).tx.T1.amount).toBe(100);
    expect(st.damaged).toBe(2);
    // stays reported while the damaged files remain, without re-reading them
    const reads = vi.spyOn(remote, 'read');
    const st2 = await B.syncOnce();
    expect(st2).toMatchObject({ state: 'error', error: 'other', damaged: 2 });
    expect(reads).not.toHaveBeenCalled();
    // a changed sha is retried; once repaired the error clears
    const dx = `spaces/${S1}/events/DX/2026-01.enc`;
    const dy = `spaces/${S1}/events/DY/2026-01.enc`;
    const good = await seal(k, [], dx);
    await remote.write(dx, JSON.stringify(good), (await remote.read(dx))!.sha);
    expect(await B.syncOnce()).toMatchObject({ state: 'error', error: 'other', damaged: 1 });
    await remote.write(dy, JSON.stringify(await seal(k, [], dy)), (await remote.read(dy))!.sha);
    const st3 = await B.syncOnce();
    expect(st3).toMatchObject({ state: 'idle', damaged: 0 });
    expect(st3.error).toBeUndefined();
  });

  it('file cache write failures do not break sync or cause repeated writes', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const cache = new MemoryCache();
    cache.set = async () => {
      throw new Error('storage-unavailable');
    };
    const A = engine(remote, ring({ [S1]: k }), 'DA', c, { cache });
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    const writes = vi.spyOn(remote, 'write');
    expect(await A.syncOnce()).toMatchObject({ state: 'idle', pending: 0 });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(await A.syncOnce()).toMatchObject({ state: 'idle', pending: 0 });
    expect(writes).toHaveBeenCalledTimes(1);
    // pulling another device's file also tolerates the failing cache
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await B.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    await B.syncOnce();
    expect(await A.syncOnce()).toMatchObject({ state: 'idle' });
    expect(Object.keys(A.state(S1).tx).sort()).toEqual(['T1', 'T2']);
  });

  it('ephemeral mode never writes to the cache', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const cache = new MemoryCache();
    const sets = vi.spyOn(cache, 'set');
    const A = engine(remote, ring({ [S1]: k }), 'DA', c, { cache, mode: 'ephemeral' });
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await B.record(S1, { op: 'put', type: 'tx', key: 'T0', data: txData(1) });
    await B.syncOnce();
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.syncOnce();
    await A.syncOnce();
    expect(A.status().pending).toBe(0);
    expect(Object.keys(A.state(S1).tx).sort()).toEqual(['T0', 'T1']);
    expect(sets).not.toHaveBeenCalled();
  });

  it('a new round clears the previous error while syncing', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    remote.failNext('auth');
    expect((await A.syncOnce()).error).toBe('auth');
    const seen: Array<{ state: string; error?: string }> = [];
    A.subscribe(() => seen.push(A.status()));
    await A.syncOnce();
    const syncing = seen.find((s) => s.state === 'syncing');
    expect(syncing).toBeDefined();
    expect(syncing!.error).toBeUndefined();
  });

  it('a damaged update keeps the previous good state for that file', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.syncOnce();
    await B.syncOnce();
    const p = `spaces/${S1}/events/DA/2026-01.enc`;
    const cur = await remote.read(p);
    await remote.write(p, 'garbage', cur!.sha);
    expect(await B.syncOnce()).toMatchObject({ error: 'other', damaged: 1 });
    expect(B.state(S1).tx.T1.amount).toBe(100);
  });

  it('non-RemoteError from the remote is reported as other and does not throw', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    remote.list = async () => {
      throw new TypeError('bad response');
    };
    expect(await A.syncOnce()).toMatchObject({ state: 'error', error: 'other', pending: 1 });
  });

  it('write conflict re-reads once and retries, keeping the other events', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await A.syncOnce();
    // a second instance of the same device (e.g. another tab) writes to the same file
    const A2 = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A2.syncOnce();
    c.tick();
    await A2.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    await A2.syncOnce();
    c.tick();
    await A.record(S1, { op: 'put', type: 'tx', key: 'T3', data: txData(300) });
    // A's listing is stale, so it writes with an outdated sha and hits a conflict
    const realList = remote.list.bind(remote);
    const stale = await realList();
    remote.list = async () => stale;
    const st = await A.syncOnce();
    remote.list = realList;
    expect(st).toMatchObject({ state: 'idle', pending: 0 });
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await B.syncOnce();
    expect(Object.keys(B.state(S1).tx).sort()).toEqual(['T1', 'T2', 'T3']);
  });

  it('serializes syncOnce and keeps records made during a sync', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    let active = 0;
    let maxActive = 0;
    const realList = remote.list.bind(remote);
    remote.list = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return realList();
    };
    const p1 = A.syncOnce();
    const p2 = A.syncOnce();
    const rec = A.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(200) });
    await Promise.all([p1, p2, rec]);
    expect(maxActive).toBe(1);
    await A.syncOnce();
    expect(A.status().pending).toBe(0);
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    await B.syncOnce();
    expect(Object.keys(B.state(S1).tx).sort()).toEqual(['T1', 'T2']);
  });

  it('subscribe is notified on record, pull and status changes; unsubscribe works', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c);
    const B = engine(remote, ring({ [S1]: k }), 'DB', c);
    const fa = vi.fn();
    const unA = A.subscribe(fa);
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    expect(fa).toHaveBeenCalled();
    fa.mockClear();
    await A.syncOnce();
    expect(fa).toHaveBeenCalled();
    const fb = vi.fn();
    B.subscribe(fb);
    await B.syncOnce();
    expect(fb).toHaveBeenCalled();
    unA();
    fa.mockClear();
    await A.record(S1, { op: 'put', type: 'tx', key: 'T2', data: txData(1) });
    expect(fa).not.toHaveBeenCalled();
  });

  it('ephemeral mode pushes immediately on record', async () => {
    const remote = new MemoryRemote();
    const k = await generateKey();
    const c = clock();
    const A = engine(remote, ring({ [S1]: k }), 'DA', c, { mode: 'ephemeral' });
    await A.record(S1, { op: 'put', type: 'tx', key: 'T1', data: txData(100) });
    await vi.waitFor(async () => expect((await remote.list()).length).toBe(1));
    await vi.waitFor(() => expect(A.status().state).toBe('idle'));
    expect(A.status().pending).toBe(0);
  });

  it('stopAndWait clears the interval and waits for a running sync', async () => {
    const inner = new MemoryRemote();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: RemoteStore = {
      list: async () => { await gate; return inner.list(); },
      read: (p) => inner.read(p),
      write: (p, t, s) => inner.write(p, t, s),
      remove: (p, s) => inner.remove(p, s),
      info: () => inner.info(),
    };
    const k = await generateKey();
    const A = engine(slow, ring({ [S1]: k }), 'DA', clock());
    A.start(1000);
    let done = false;
    const w = A.stopAndWait().then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    release();
    await w;
    expect(done).toBe(true);
    expect(A.status().state).toBe('idle');
  });
});
