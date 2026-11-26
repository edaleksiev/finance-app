import { DEFAULT_FORMAT, type NumberFormat } from '../core/money';
import { newId } from '../core/ids';
import { CACHE_DB_NAME } from './cache';

export type DeviceMode = 'trusted' | 'ephemeral';
export interface DeviceSettings {
  mode: DeviceMode;
  lang: 'en' | 'tr';
  deviceId: string;
  numberFormat: NumberFormat;
}

const KEY = 'app.device';
const WIPE_TIMEOUT_MS = 10_000;

function valid(s: unknown): s is DeviceSettings {
  if (!s || typeof s !== 'object') return false;
  const o = s as Record<string, unknown>;
  const f = o.numberFormat as Record<string, unknown> | null;
  return (
    (o.mode === 'trusted' || o.mode === 'ephemeral') &&
    (o.lang === 'en' || o.lang === 'tr') &&
    typeof o.deviceId === 'string' &&
    o.deviceId.length > 0 &&
    !!f &&
    typeof f === 'object' &&
    (f.decimal === ',' || f.decimal === '.') &&
    (f.group === '.' || f.group === ',' || f.group === ' ' || f.group === '')
  );
}

export function loadDeviceSettings(): DeviceSettings | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const p: unknown = JSON.parse(raw);
    if (!valid(p)) return null;
    return { mode: p.mode, lang: p.lang, deviceId: p.deviceId, numberFormat: { decimal: p.numberFormat.decimal, group: p.numberFormat.group } };
  } catch {
    return null;
  }
}

/** Persists only in trusted mode; ephemeral mode never touches storage. */
export function saveDeviceSettings(s: DeviceSettings): void {
  if (s.mode !== 'trusted') return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: settings stay in memory only */
  }
}

/** Fresh settings, never persisted; touches no storage API. */
export function ephemeralSettings(lang: 'en' | 'tr'): DeviceSettings {
  return { mode: 'ephemeral', lang, deviceId: newId(), numberFormat: { ...DEFAULT_FORMAT } };
}

export type WipeStep = 'indexedDB' | 'localStorage' | 'serviceWorker' | 'caches';
export interface WipeResult {
  ok: boolean;
  failed: WipeStep[];
}

function deleteIdb(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('blocked')), WIPE_TIMEOUT_MS);
    try {
      const req = indexedDB.deleteDatabase(CACHE_DB_NAME);
      req.onsuccess = () => {
        clearTimeout(timer);
        resolve();
      };
      req.onerror = () => {
        clearTimeout(timer);
        reject(new Error('idb-delete-failed'));
      };
      // onblocked: keep waiting until success or timeout
    } catch (e) {
      clearTimeout(timer);
      reject(e);
    }
  });
}

/** Runs every step; reports which ones failed (never claims success falsely). */
export async function wipeDevice(): Promise<WipeResult> {
  const steps: Array<[WipeStep, () => Promise<unknown>]> = [
    ['indexedDB', deleteIdb],
    ['localStorage', async () => localStorage.removeItem(KEY)],
    [
      'serviceWorker',
      async () => {
        if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
        }
      },
    ],
    [
      'caches',
      async () => {
        if (typeof caches !== 'undefined') {
          const names = await caches.keys();
          await Promise.all(names.map((n) => caches.delete(n)));
        }
      },
    ],
  ];
  const results = await Promise.allSettled(steps.map(([, f]) => f()));
  const failed = steps.filter((_, i) => results[i].status === 'rejected').map(([n]) => n);
  return { ok: failed.length === 0, failed };
}
