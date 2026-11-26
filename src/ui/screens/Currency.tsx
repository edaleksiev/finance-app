import { useEffect, useState } from 'preact/hooks';
import { formatAmount, parseAmount, type Currency as Cur } from '../../core/money';
import { todayISO } from '../../core/period';
import { balances } from '../../domain/balances';
import { avgRate, sendCalculator } from '../../domain/fx';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, rateText } from '../components/Amount';
import { parseRate } from '../components/forms';
import { PeriodPicker, usePeriod } from '../components/PeriodPicker';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { go } from '../router';

const enc = encodeURIComponent;

export function Currency(p: ScreenCtx & { spaceId: ID }) {
  const ctx = useCtx(p);
  const state = ctx?.engine.state(p.spaceId);
  const { per, shift, setShift, isCurrent } = usePeriod(state?.meta?.periodStartDay ?? 1);
  const [amount, setAmount] = useState('');
  const [fromC, setFromC] = useState<Cur>('');
  const [toC, setToC] = useState<Cur>('');
  const [rateIn, setRateIn] = useState<string | null>(null);
  const currencies = state?.meta?.currencies ?? [];
  const single = !!state?.meta && currencies.length <= 1;
  useEffect(() => {
    if (single) go(`/s/${enc(p.spaceId)}`);
  }, [single, p.spaceId]);
  if (!ctx || !state || !state.meta || single) return null;
  const { numberFormat } = ctx;
  const dec = numberFormat.decimal;
  const fmt = (v: number, c: string) => formatAmount(v, c, numberFormat);
  const today = todayISO();

  const from = currencies.includes(fromC) ? fromC : state.meta.baseCurrency;
  const toOpts = currencies.filter((c) => c !== from);
  const to = toOpts.includes(toC) ? toC : toOpts[0];
  const exAll = Object.values(state.exchange).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  const exPer = exAll.filter((x) => x.date >= per.start && x.date <= per.end);
  const transfersIn = Object.values(state.transfer)
    .filter((x) => x.direction === 'in' && x.date >= per.start && x.date <= per.end)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const bal = balances(state, isCurrent ? today : per.end);
  const lastEx = [...exAll].reverse().find((x) => x.fromCurrency === from && x.toCurrency === to && x.fromAmount > 0);
  const defaultRate = lastEx ? rateText(lastEx.fromAmount, lastEx.toAmount, dec) : '';
  const rateText_ = rateIn ?? defaultRate;
  const sendM = parseAmount(amount);
  const rate = parseRate(rateText_);
  const ok = sendM !== null && sendM > 0 && rate !== null && to !== undefined;
  const res = ok ? sendCalculator(state, { sendAmount: sendM, rate, from, to, period: per, today }) : null;
  const avgs = currencies.flatMap((a) =>
    currencies.filter((b) => b !== a).flatMap((b) => {
      const r = avgRate(state, per, a, b);
      return r === undefined ? [] : [{ a, b, r }];
    }),
  );

  return (
    <main class="card">
      <h1>{t('fx.title')}</h1>
      <p><a href={`#/s/${enc(p.spaceId)}`}>{t('common.backDash')}</a></p>
      <p class="note">{spaceName(state, p.spaceId)}</p>
      <PeriodPicker period={per} shift={shift} onShift={setShift} />

      <section class="section">
        <h2>{t('fx.balances')}</h2>
        <ul class="list">
          {currencies.map((c) => (
            <li key={c} class="spread"><span>{c}</span><strong>{fmt(bal[c] ?? 0, c)}</strong></li>
          ))}
        </ul>
      </section>

      <section class="section">
        <h2>{t('fx.transfers')}</h2>
        {transfersIn.length === 0 ? <p class="note">{t('fx.noTransfers')}</p> : null}
        <ul class="list">
          {transfersIn.map((x) => (
            <li key={x.id} class="spread"><span>{x.date}</span><span>{fmt(x.amount, x.currency)}</span></li>
          ))}
        </ul>
      </section>

      <section class="section">
        <h2>{t('fx.exchanges')}</h2>
        {exPer.length === 0 ? <p class="note">{t('fx.noExchanges')}</p> : null}
        <ul class="list">
          {exPer.map((x) => (
            <li key={x.id} class="spread" data-testid={`ex-${x.id}`}>
              <span>
                {x.date} · {t('fx.exchangeLine', { from: fmt(x.fromAmount, x.fromCurrency), to: fmt(x.toAmount, x.toCurrency) })}
              </span>
              <small>{t('fx.rateLine', { rate: rateText(x.fromAmount, x.toAmount, dec) })}</small>
            </li>
          ))}
        </ul>
        {avgs.length > 0 ? <h3>{t('fx.avgRates')}</h3> : null}
        <ul class="list">
          {avgs.map((x) => (
            <li key={x.a + x.b} data-testid={`avg-${x.a}-${x.b}`}>{t('fx.avgLine', { from: x.a, to: x.b, rate: x.r.toFixed(4).replace('.', dec) })}</li>
          ))}
        </ul>
      </section>

      <section class="section">
        <h2>{t('fx.calc')}</h2>
        <AmountInput label={t('fx.sendAmount')} value={amount} onInput={setAmount} />
        <CurrencySelect label={t('fx.fromCurrency')} value={from} options={currencies} onChange={(c) => { setFromC(c); setRateIn(null); }} />
        <CurrencySelect label={t('fx.toCurrency')} value={to ?? ''} options={toOpts} onChange={(c) => { setToC(c); setRateIn(null); }} />
        <div class="field">
          <label>
            <span>{t('fx.rate')}</span>
            <input type="text" inputMode="decimal" autoComplete="off" value={rateText_} onInput={(e) => setRateIn(e.currentTarget.value)} />
          </label>
        </div>
        {!res && (amount !== '' || rateText_ !== '') ? <p class="error" role="alert">{t('fx.invalid')}</p> : null}
        {res && to ? (
          <div data-testid="calc">
            <p>{t('fx.converted')}: <strong>{fmt(res.converted, to)}</strong></p>
            <p>{t('fx.available')}: <strong>{fmt(res.available, to)}</strong></p>
            <h3>{t('fx.dueRows')}</h3>
            {res.due.length === 0 ? <p class="note">{t('fx.noDue')}</p> : null}
            <ul class="list">
              {res.due.map((d) => (
                <li key={d.debtId + d.dueDate} class="spread" data-testid={d.covered ? 'due-covered' : 'due-uncovered'}>
                  <span>{d.dueDate} · {d.name} · {fmt(d.amount, to)}</span>
                  <small>{d.covered ? t('fx.covered') : t('fx.uncovered')}</small>
                </li>
              ))}
            </ul>
            {res.shortfall > 0 ? <p class="error">{t('fx.shortfall', { amount: fmt(res.shortfall, to) })}</p> : <p class="ok">{t('fx.surplus', { amount: fmt(res.surplus, to) })}</p>}
          </div>
        ) : null}
      </section>
    </main>
  );
}
