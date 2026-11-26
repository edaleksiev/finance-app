export interface Period {
  key: string; // 'YYYY-MM' of the period's END month
  start: string; // ISO date, inclusive
  end: string; // ISO date, inclusive
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const iso = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const parse = (s: string): [number, number, number] => {
  const [y, m, d] = s.split('-').map(Number);
  return [y, m, d];
};
const dim = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Calendar-day number (timezone-free). */
const dayNum = (s: string) => {
  const [y, m, d] = parse(s);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};
const addMonths = (y: number, m: number, n: number): [number, number] => {
  const t = y * 12 + (m - 1) + n;
  return [Math.floor(t / 12), (t % 12) + 1];
};
export const addDays = (s: string, n: number) => {
  const dt = new Date((dayNum(s) + n) * 86400000);
  return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
};
const startOf = (y: number, m: number, sd: number) => iso(y, m, Math.min(sd, dim(y, m)));

/** Period whose END falls in month (y, m). */
function byKey(y: number, m: number, sd: number): Period {
  const key = `${pad(y, 4)}-${pad(m)}`;
  if (sd <= 1) {
    const [ny, nm] = addMonths(y, m, 1);
    return { key, start: iso(y, m, 1), end: addDays(iso(ny, nm, 1), -1) };
  }
  const [py, pm] = addMonths(y, m, -1);
  return { key, start: startOf(py, pm, sd), end: addDays(startOf(y, m, sd), -1) };
}

export function periodOf(date: string, startDay: number): Period {
  const [y, m] = parse(date);
  if (startDay <= 1) return byKey(y, m, 1);
  // on/after this month's start date the period ends next month
  if (date >= startOf(y, m, startDay)) {
    const [ny, nm] = addMonths(y, m, 1);
    return byKey(ny, nm, startDay);
  }
  return byKey(y, m, startDay);
}

export function shiftPeriod(p: Period, n: number, startDay: number): Period {
  const [y, m] = parse(`${p.key}-01`);
  const [ny, nm] = addMonths(y, m, n);
  return byKey(ny, nm, startDay);
}

export function periodDays(p: Period): number {
  return dayNum(p.end) - dayNum(p.start) + 1;
}

/** Days remaining in the period including today; clamped to 0..periodDays. */
export function daysLeft(p: Period, today: string): number {
  const left = dayNum(p.end) - dayNum(today) + 1;
  return Math.max(0, Math.min(periodDays(p), left));
}

export function todayISO(): string {
  const d = new Date();
  return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
