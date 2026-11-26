import type { Currency, Minor } from '../core/money';
import { daysLeft, periodDays, shiftPeriod, type Period } from '../core/period';
import { balances } from './balances';
import { pendingRecurring } from './recurring';
import type { SpaceState } from './types';

const dayNum = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

function variableSpend(s: SpaceState, start: string, end: string, currency: Currency): Minor {
  let sum = 0;
  for (const t of Object.values(s.tx)) {
    if (t.kind !== 'expense' || t.currency !== currency || t.recurringId || t.debtId) continue;
    if (t.date >= start && t.date <= end) sum += t.amount;
  }
  return sum;
}

function hasActivity(s: SpaceState, p: Period, currency: Currency): boolean {
  const inP = (d: string) => d >= p.start && d <= p.end;
  return (
    Object.values(s.tx).some((t) => t.currency === currency && inP(t.date)) ||
    Object.values(s.transfer).some((t) => t.currency === currency && inP(t.date)) ||
    Object.values(s.exchange).some((x) => (x.fromCurrency === currency || x.toCurrency === currency) && inP(x.date))
  );
}

export function forecastEnd(
  s: SpaceState, p: Period, today: string, currency: Currency, startDay: number,
): { now: Minor; pendingFixed: Minor; dailyRate: Minor; projected: Minor } {
  const now = balances(s, today)[currency] ?? 0;

  let pendingFixed = 0;
  for (const r of pendingRecurring(s, p)) {
    if (r.paid || r.rec.currency !== currency) continue;
    pendingFixed += r.rec.kind === 'expense' ? r.rec.amount : -r.rec.amount;
  }

  const daysElapsed = Math.max(1, Math.min(periodDays(p), dayNum(today) - dayNum(p.start) + 1));
  const cur = variableSpend(s, p.start, today, currency);

  let histSpend = 0;
  let histDays = 0;
  let found = 0;
  for (let i = 1; i <= 3; i++) {
    const q = shiftPeriod(p, -i, startDay);
    if (!hasActivity(s, q, currency)) continue;
    histSpend += variableSpend(s, q.start, q.end, currency);
    histDays += periodDays(q);
    found++;
  }

  const curRate = cur / daysElapsed;
  const histRate = found ? histSpend / histDays : 0;
  let rate: number;
  if (!found) rate = curRate;
  else if (daysElapsed === 1 && cur === 0) rate = histRate;
  else rate = 0.5 * curRate + 0.5 * histRate;
  const dailyRate = Math.round(rate);

  const left = daysLeft(p, today);
  const projected = Math.round(now - pendingFixed - dailyRate * Math.max(0, left - 1));
  return { now: Math.round(now), pendingFixed: Math.round(pendingFixed), dailyRate, projected };
}
