import { open, seal, type Envelope } from '../crypto/aead';
import { newId } from '../core/ids';
import { emptyState, reduce } from '../domain/events';
import type { Event, ID, SpaceState } from '../domain/types';
import type { LocalCache } from '../storage/cache';
import type { DeviceMode } from '../storage/deviceSettings';
import { RemoteError, type RemoteErrorCode, type RemoteStore } from '../storage/remote';

export interface Keyring {
  key(spaceId: ID): CryptoKey | undefined;
  spaceIds(): ID[];
}

export type SyncStatus = {
  state: 'idle' | 'syncing' | 'offline' | 'error';
  lastSyncAt?: number;
  pending: number;
  /** remote files skipped because they cannot be opened; while > 0, error stays 'other' */
  damaged: number;
  error?: RemoteErrorCode;
};

export interface SyncEngineOptions {
  remote: RemoteStore;
  cache: LocalCache;
  keyring: Keyring;
  deviceId: ID;
  userId: ID;
  mode: DeviceMode;
  now?: () => number;
}

/** Cached remote file: the ENCRYPTED text exactly as on the remote. */
interface CachedFile {
  sha: string;
  text: string;
}

/** In-memory decrypted file. */
interface MemFile {
  sha: string;
  text: string;
  spaceId: ID;
  events: Event[];
}

const FILE_PREFIX = 'file:';
const OUTBOX_PREFIX = 'outbox:';
const DEFAULT_INTERVAL_MS = 45000;
const PATH_RE = /^spaces\/([^/]+)\/events\/([^/]+)\/(\d{4}-\d{2})\.enc$/;

export function eventPath(spaceId: ID, deviceId: ID, ts: number): string {
  return `spaces/${spaceId}/events/${deviceId}/${new Date(ts).toISOString().slice(0, 7)}.enc`;
}

function parsePath(path: string): { spaceId: ID; deviceId: ID } | null {
  const m = PATH_RE.exec(path);
  return m ? { spaceId: m[1], deviceId: m[2] } : null;
}

function sortEvents(evs: Event[]): Event[] {
  return evs.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function mergeEvents(...lists: Event[][]): Event[] {
  const byId = new Map<string, Event>();
  for (const l of lists) for (const e of l) if (!byId.has(e.id)) byId.set(e.id, e);
  return sortEvents([...byId.values()]);
}

/** Thrown internally when a file cannot be decrypted/parsed. */
class BadFileError extends Error {}

function codeOf(e: unknown): RemoteErrorCode {
  return e instanceof RemoteError ? e.code : 'other';
}

export class SyncEngine {
  private readonly remote: RemoteStore;
  private readonly cache: LocalCache;
  private readonly keyring: Keyring;
  private readonly deviceId: ID;
  private readonly userId: ID;
  private readonly mode: DeviceMode;
  private readonly now: () => number;

  private files = new Map<string, MemFile>();
  private outbox = new Map<ID, Event[]>();
  /** path → sha of a remote version that failed to open (reported once, not retried). */
  private bad = new Map<string, string>();
  private states = new Map<ID, SpaceState>();
  private st: SyncStatus = { state: 'idle', pending: 0, damaged: 0 };
  private listeners = new Set<() => void>();

  private running: Promise<SyncStatus> | null = null;
  private queued: Promise<SyncStatus> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(o: SyncEngineOptions) {
    this.remote = o.remote;
    this.cache = o.cache;
    this.keyring = o.keyring;
    this.deviceId = o.deviceId;
    this.userId = o.userId;
    this.mode = o.mode;
    this.now = o.now ?? Date.now;
  }

  // ---------- public API ----------

  /** Restore cached (encrypted) files and the sealed outbox. Undecryptable entries are ignored. */
  async load(): Promise<void> {
    const touched = new Set<ID>();
    for (const ck of await this.cache.keys(FILE_PREFIX)) {
      const path = ck.slice(FILE_PREFIX.length);
      const p = parsePath(path);
      const key = p && this.keyring.key(p.spaceId);
      if (!p || !key) continue;
      const c = await this.cache.get<CachedFile>(ck);
      if (!c || typeof c.sha !== 'string' || typeof c.text !== 'string') continue;
      try {
        const events = await this.decryptFile(key, path, c.text);
        this.files.set(path, { sha: c.sha, text: c.text, spaceId: p.spaceId, events });
        touched.add(p.spaceId);
      } catch {
        /* damaged cache entry: the next pull replaces it */
      }
    }
    for (const ck of await this.cache.keys(OUTBOX_PREFIX)) {
      const spaceId = ck.slice(OUTBOX_PREFIX.length);
      const key = this.keyring.key(spaceId);
      if (!key) continue;
      const env = await this.cache.get<Envelope>(ck);
      if (!env) continue;
      try {
        const evs = await open<unknown>(key, env, ck);
        if (Array.isArray(evs)) {
          this.outbox.set(spaceId, mergeEvents(this.outbox.get(spaceId) ?? [], evs as Event[]));
          touched.add(spaceId);
        }
      } catch {
        /* damaged outbox entry: nothing recoverable */
      }
    }
    for (const s of touched) this.rebuild(s);
    this.st = { ...this.st, pending: this.pendingCount() };
    this.emit();
  }

  /** Apply locally at once; the event is pushed on the next sync (immediately in ephemeral mode). */
  async record(spaceId: ID, e: Pick<Event, 'op' | 'type' | 'key' | 'data'>): Promise<Event> {
    const key = this.keyring.key(spaceId);
    if (!key) throw new Error('no key for space');
    const ev: Event = {
      id: newId(),
      ts: this.now(),
      device: this.deviceId,
      user: this.userId,
      op: e.op,
      type: e.type,
      key: e.key,
      ...(e.data !== undefined ? { data: structuredClone(e.data) } : {}),
    };
    this.outbox.set(spaceId, [...(this.outbox.get(spaceId) ?? []), ev]);
    this.rebuild(spaceId);
    this.st = { ...this.st, pending: this.pendingCount() };
    this.emit();
    await this.persistOutbox(spaceId);
    if (this.mode === 'ephemeral') void this.syncOnce();
    return ev;
  }

  /** One pull+push round. Serialized: a call during a running round runs once after it. Never throws. */
  syncOnce(): Promise<SyncStatus> {
    if (this.queued) return this.queued;
    if (this.running) {
      this.queued = this.running.then(() => {
        this.queued = null;
        return this.runNow();
      });
      return this.queued;
    }
    return this.runNow();
  }

  state(spaceId: ID): SpaceState {
    return this.states.get(spaceId) ?? emptyState();
  }

  status(): SyncStatus {
    return { ...this.st };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  start(intervalMs: number = DEFAULT_INTERVAL_MS): void {
    this.stop();
    this.timer = setInterval(() => void this.syncOnce(), intervalMs);
    void this.syncOnce();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Stops the interval and waits until no sync round is running or queued. */
  async stopAndWait(): Promise<void> {
    this.stop();
    while (this.queued || this.running) {
      try {
        await (this.queued ?? this.running);
      } catch {
        /* runNow never rejects; guard anyway */
      }
    }
  }

  // ---------- internals ----------

  private runNow(): Promise<SyncStatus> {
    const p = this.doSync().catch((): SyncStatus => {
      // doSync handles its own errors; this is a last-resort guard
      this.setStatus({ state: 'error', error: 'other', lastSyncAt: this.st.lastSyncAt, pending: this.pendingCount(), damaged: this.bad.size });
      return this.status();
    });
    this.running = p.finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doSync(): Promise<SyncStatus> {
    this.setStatus({ state: 'syncing', lastSyncAt: this.st.lastSyncAt, pending: this.pendingCount(), damaged: this.bad.size });
    let ownDamaged = false;
    try {
      await this.pull();
      ownDamaged = await this.push();
    } catch (e) {
      const code = codeOf(e);
      if (code === 'public-repo') this.stop();
      this.setStatus({
        state: code === 'offline' ? 'offline' : 'error',
        error: code,
        lastSyncAt: this.st.lastSyncAt,
        pending: this.pendingCount(),
        damaged: this.bad.size,
      });
      return this.status();
    }
    const at = this.now();
    const damaged = this.bad.size;
    this.setStatus(
      damaged > 0 || ownDamaged
        ? { state: 'error', error: 'other', lastSyncAt: at, pending: this.pendingCount(), damaged }
        : { state: 'idle', lastSyncAt: at, pending: this.pendingCount(), damaged },
    );
    return this.status();
  }

  /** Unopenable files are tracked in `bad` (retried when their sha changes). Throws on remote errors. */
  private async pull(): Promise<void> {
    const listed = await this.remote.list();
    const changed = new Set<ID>();
    try {
      for (const f of listed) {
        const p = parsePath(f.path);
        if (!p) continue;
        const key = this.keyring.key(p.spaceId);
        if (!key) continue; // never read spaces we have no key for
        const cur = this.files.get(f.path);
        if (cur && cur.sha === f.sha) continue;
        if (this.bad.get(f.path) === f.sha) continue; // still the same damaged version: stays reported
        const r = await this.remote.read(f.path);
        if (!r) continue; // vanished between list and read
        try {
          await this.accept(key, f.path, p.spaceId, r.sha, r.text);
          this.bad.delete(f.path);
          changed.add(p.spaceId);
        } catch (e) {
          if (!(e instanceof BadFileError)) throw e;
          this.bad.set(f.path, f.sha);
        }
      }
    } finally {
      // also on a mid-pull remote error: files accepted so far are reflected in state
      for (const s of changed) this.rebuild(s);
      if (changed.size) this.emit();
    }
  }

  /** Push the outbox: one write per own file. Returns true if an own file could not be opened. */
  private async push(): Promise<boolean> {
    let damaged = false;
    for (const [spaceId, evs] of [...this.outbox]) {
      const key = this.keyring.key(spaceId);
      if (!key || evs.length === 0) continue;
      const groups = new Map<string, Event[]>();
      for (const e of evs) {
        const path = eventPath(spaceId, this.deviceId, e.ts);
        groups.set(path, [...(groups.get(path) ?? []), e]);
      }
      for (const [path, pending] of groups) {
        try {
          await this.pushFile(key, spaceId, path, pending);
        } catch (e) {
          if (!(e instanceof BadFileError)) throw e;
          damaged = true; // own file unreadable: keep these events in the outbox
        }
      }
    }
    return damaged;
  }

  private async pushFile(key: CryptoKey, spaceId: ID, path: string, pending: Event[]): Promise<void> {
    let base = this.files.get(path);
    if (!base) {
      const r = await this.remote.read(path);
      if (r) base = await this.accept(key, path, spaceId, r.sha, r.text);
    }
    try {
      await this.writeMerged(key, spaceId, path, pending, base);
    } catch (e) {
      if (codeOf(e) !== 'conflict') throw e;
      const r = await this.remote.read(path);
      base = r ? await this.accept(key, path, spaceId, r.sha, r.text) : undefined;
      await this.writeMerged(key, spaceId, path, pending, base);
    }
    const pushed = new Set(pending.map((e) => e.id));
    const left = (this.outbox.get(spaceId) ?? []).filter((e) => !pushed.has(e.id));
    if (left.length) this.outbox.set(spaceId, left);
    else this.outbox.delete(spaceId);
    this.rebuild(spaceId);
    this.st = { ...this.st, pending: this.pendingCount() };
    this.emit();
    await this.persistOutbox(spaceId);
  }

  private async writeMerged(key: CryptoKey, spaceId: ID, path: string, pending: Event[], base: MemFile | undefined): Promise<void> {
    const events = mergeEvents(base?.events ?? [], pending);
    const text = JSON.stringify(await seal(key, events, path));
    const sha = await this.remote.write(path, text, base?.sha);
    this.files.set(path, { sha, text, spaceId, events });
    await this.cacheSet(FILE_PREFIX + path, { sha, text } satisfies CachedFile);
  }

  /** Decrypt a remote file; on success store it in memory and (encrypted) in the cache. */
  private async accept(key: CryptoKey, path: string, spaceId: ID, sha: string, text: string): Promise<MemFile> {
    const events = await this.decryptFile(key, path, text);
    const f: MemFile = { sha, text, spaceId, events };
    this.files.set(path, f);
    await this.cacheSet(FILE_PREFIX + path, { sha, text } satisfies CachedFile);
    return f;
  }

  private async decryptFile(key: CryptoKey, path: string, text: string): Promise<Event[]> {
    let env: Envelope;
    try {
      env = JSON.parse(text) as Envelope;
    } catch {
      throw new BadFileError('not json');
    }
    let evs: unknown;
    try {
      evs = await open<unknown>(key, env, path);
    } catch {
      throw new BadFileError('decrypt');
    }
    if (!Array.isArray(evs)) throw new BadFileError('not an event list');
    return evs.filter((e): e is Event => typeof e === 'object' && e !== null && !Array.isArray(e));
  }

  /** Best-effort cache write: the cache is an optimization, and ephemeral mode never persists. */
  private async cacheSet(k: string, v: unknown): Promise<void> {
    if (this.mode === 'ephemeral') return;
    try {
      await this.cache.set(k, v);
    } catch {
      /* storage unavailable: memory state is authoritative for this session */
    }
  }

  /** Persist the current outbox of a space, sealed. Serialized so writes land in order. */
  private persistOutbox(spaceId: ID): Promise<void> {
    if (this.mode === 'ephemeral') return Promise.resolve();
    const run = async () => {
      const ck = OUTBOX_PREFIX + spaceId;
      const evs = this.outbox.get(spaceId);
      const key = this.keyring.key(spaceId);
      if (!evs || evs.length === 0 || !key) {
        await this.cache.del(ck);
        return;
      }
      await this.cache.set(ck, await seal(key, evs, ck));
    };
    this.persistChain = this.persistChain.then(run).catch(() => {
      /* storage unavailable: the outbox stays in memory and is still pushed */
    });
    return this.persistChain;
  }

  private rebuild(spaceId: ID): void {
    const all: Event[] = [];
    for (const f of this.files.values()) if (f.spaceId === spaceId) all.push(...f.events);
    all.push(...(this.outbox.get(spaceId) ?? []));
    this.states.set(spaceId, reduce(all));
  }

  private pendingCount(): number {
    let n = 0;
    for (const l of this.outbox.values()) n += l.length;
    return n;
  }

  private setStatus(s: SyncStatus): void {
    this.st = s;
    this.emit();
  }

  private emit(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch {
        /* a failing listener must not break sync */
      }
    }
  }
}
