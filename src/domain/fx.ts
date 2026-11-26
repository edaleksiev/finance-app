import type { Currency, Minor } from '../core/money';
import type { Period } from '../core/period';
import { balances } from './balances';
import { debtProgress, scheduleDates } from './debts';
import type { ID, SpaceState } from './types';

function pairExchanges(s: SpaceState, p: Period, from: Currency, to: Currency) {
  return Object.values(s.exchange)
    .filter((x) => x.fromCurrency === from && x.toCurrency === to && x.date >= p.start && x.date <= p.end && x.fromAmount > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function exchangeRates(s: SpaceState, p: Period, from: Currency, to: Currency): { date: string; rate: number }[] {
  return pairExchanges(s, p, from, to).map((x) => ({ date: x.date, rate: x.toAmount / x.fromAmount }));
}

/** Amount-weighted average rate (sum of `to` / sum of `from`); undefined when no exchanges. */
export function avgRate(s: SpaceState, p: Period, from: Currency, to: Currency): number | undefined {
  const xs = pairExchanges(s, p, from, to);
  if (xs.length === 0) return undefined;
  const f = xs.reduce((a, x) => a + x.fromAmount, 0);
  const t = xs.reduce((a, x) => a + x.toAmount, 0);
  return t / f;
}

export interface DueItem { debtId: ID; name: string; dueDate: string; amount: Minor; covered: boolean }

export interface SendInput { sendAmount: Minor; rate: number; from: Currency; to: Currency; period: Period; today: string }

export function sendCalculator(s: SpaceState, input: SendInput): {
  converted: Minor; available: Minor; due: DueItem[]; shortfall: Minor; surplus: Minor;
} {
  const { sendAmount, rate, to, period, today } = input;
  // round half up, with a tiny epsilon guard against float error (e.g. 1000 * 35.4321)
  const converted = Math.floor(sendAmount * rate + 0.5 + 1e-9);
  const available = (balances(s, today)[to] ?? 0) + converted;

  const items: Omit<DueItem, 'covered'>[] = [];
  for (const debt of Object.values(s.debt)) {
    if (debt.closed || debt.currency !== to) continue;
    const prog = debtProgress(s, debt.id, today);
    const dates = scheduleDates(debt);
    for (let i = prog.paidCount; i < dates.length; i++) {
      if (dates[i] > period.end) break;
      const amount = i === debt.count - 1 ? Math.min(debt.installment, prog.remainingAmount) : debt.installment;
      items.push({ debtId: debt.id, name: debt.name, dueDate: dates[i], amount });
    }
  }
  items.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  let cum = 0;
  let stopped = false;
  const due: DueItem[] = items.map((it) => {
    cum += it.amount;
    if (!stopped && cum > available) stopped = true;
    return { ...it, covered: !stopped };
  });
  const totalDue = items.reduce((a, it) => a + it.amount, 0);
  return { converted, available, due, shortfall: Math.max(0, totalDue - available), surplus: Math.max(0, available - totalDue) };
}
