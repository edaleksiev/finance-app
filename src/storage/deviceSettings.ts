import { DEFAULT_FORMAT, type NumberFormat } from '../core/money';
import { newId } from '../core/ids';

export type DeviceMode = 'trusted' | 'ephemeral';
export interface DeviceSettings {
  mode: DeviceMode;
  lang: 'en' | 'tr';
  deviceId: string;
  numberFormat: NumberFormat;
}

const KEY = 'app.device';
const DB_NAME = 'app-cache';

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

export async function wipeDevice(): Promise<void> {
  const steps: Array<() => Promise<unknown>> = [
    () =>
      new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      }),
    async () => localStorage.removeItem(KEY),
    async () => {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    },
    async () => {
      if (typeof caches !== 'undefined') {
        const names = await caches.keys();
        await Promise.all(names.map((n) => caches.delete(n)));
      }
    },
  ];
  await Promise.all(steps.map((s) => s().catch(() => undefined)));
}
