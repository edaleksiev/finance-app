import { useRef, useState } from 'preact/hooks';

export const validDate = (d: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

export const validPeriodKey = (k: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(k);

/** Integer from text; null when not a whole number. */
export function parseInt10(s: string): number | null {
  return /^\d{1,6}$/.test(s.trim()) ? Number(s.trim()) : null;
}

/** Positive decimal rate with comma or dot ("35,4321"); null when invalid. */
export function parseRate(s: string): number | null {
  const x = s.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(x)) return null;
  const n = Number(x);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Runs one async save at a time (sync in-flight ref); failures become `err`. Returns true on success. */
export function useSaver() {
  const inflight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    if (inflight.current) return false;
    inflight.current = true;
    setBusy(true);
    setErr(false);
    try {
      await fn();
      return true;
    } catch {
      setErr(true);
      return false;
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };
  return { run, busy, err, clearErr: () => setErr(false) };
}
