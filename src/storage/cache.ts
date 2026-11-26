import type { DeviceMode } from './deviceSettings';

export interface LocalCache {
  get<T>(k: string): Promise<T | undefined>;
  set(k: string, v: unknown): Promise<void>;
  del(k: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
  clear(): Promise<void>;
}

export const CACHE_DB_NAME = 'app-cache';
const STORE = 'kv';

export class MemoryCache implements LocalCache {
  private m = new Map<string, unknown>();
  async get<T>(k: string): Promise<T | undefined> {
    return this.m.has(k) ? (structuredClone(this.m.get(k)) as T) : undefined;
  }
  async set(k: string, v: unknown): Promise<void> {
    this.m.set(k, structuredClone(v));
  }
  async del(k: string): Promise<void> {
    this.m.delete(k);
  }
  async keys(prefix = ''): Promise<string[]> {
    return [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  async clear(): Promise<void> {
    this.m.clear();
  }
}

export class IdbCache implements LocalCache {
  private db: Promise<IDBDatabase> | null = null;
  constructor(private dbName = CACHE_DB_NAME) {}

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        try {
          if (typeof indexedDB === 'undefined') throw new Error('no idb');
          const req = indexedDB.open(this.dbName, 1);
          req.onupgradeneeded = () => req.result.createObjectStore(STORE);
          req.onsuccess = () => {
            const db = req.result;
            // let wipeDevice's deleteDatabase proceed; reopen lazily afterwards
            db.onversionchange = () => {
              db.close();
              this.db = null;
            };
            resolve(db);
          };
          req.onerror = () => reject(new Error('storage-unavailable'));
          req.onblocked = () => reject(new Error('storage-unavailable'));
        } catch {
          reject(new Error('storage-unavailable'));
        }
      });
      this.db.catch(() => {
        this.db = null;
      });
    }
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      try {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(new Error('storage-unavailable'));
        tx.onabort = () => reject(new Error('storage-unavailable'));
      } catch {
        reject(new Error('storage-unavailable'));
      }
    });
  }

  get<T>(k: string): Promise<T | undefined> {
    return this.run<T | undefined>('readonly', (s) => s.get(k));
  }
  async set(k: string, v: unknown): Promise<void> {
    await this.run('readwrite', (s) => s.put(v, k));
  }
  async del(k: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(k));
  }
  async keys(prefix = ''): Promise<string[]> {
    const all = await this.run<IDBValidKey[]>('readonly', (s) => s.getAllKeys());
    return all.map(String).filter((k) => k.startsWith(prefix)).sort();
  }
  async clear(): Promise<void> {
    await this.run('readwrite', (s) => s.clear());
  }
}

export function makeCache(mode: DeviceMode): LocalCache {
  return mode === 'trusted' ? new IdbCache() : new MemoryCache();
}
