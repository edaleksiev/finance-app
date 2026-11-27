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
import { Icon } from '../icons';
import { Badge } from '../kit/Badge';
import { Card } from '../kit/Card';
import { StatCard } from '../kit/StatCard';
import { Table } from '../kit/Table';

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
    <div class="dash mg mg-fx">
      <div class="dash-head">
        <div>
          <h2 class="dash-title">{t('fx.title')}</h2>
          <p class="dash-period">{spaceName(state, p.spaceId)}</p>
        </div>
        <div class="dash-head-actions">
          <PeriodPicker period={per} shift={shift} onShift={setShift} />
          <a class="k-btn outline" href={`#/s/${enc(p.spaceId)}`}>{t('common.backDash')}</a>
        </div>
      </div>

      <section class="mg-sec" aria-label={t('fx.balances')}>
        <h3 class="mg-sec-title">{t('fx.balances')}</h3>
        <div class="dash-stats mg-stats">
          {currencies.map((c, i) => (
            <div key={c}>
              <StatCard icon="wallet" tone={(['blue', 'purple', 'green', 'coral'] as const)[i % 4]} label={c} value={fmt(bal[c] ?? 0, c)} />
            </div>
          ))}
        </div>
      </section>

      <div class="dash-row mg-split">
        <div class="mg-col">
          <Card title={t('fx.exchanges')} class="mg-table">
            <Table
              empty={t('fx.noExchanges')}
              columns={[
                { key: 'date', header: t('fx.col.date') },
                { key: 'what', header: t('fx.col.exchange'), class: 'c-name' },
                { key: 'rate', header: t('fx.rate'), align: 'right' },
              ]}
              rowProps={(i) => ({ key: exPer[i].id, testId: `ex-${exPer[i].id}` })}
              rows={exPer.map((x) => ({
                date: x.date,
                what: (
                  <span class="mg-name">
                    <span class="mg-icon sm tone-purple" aria-hidden="true"><Icon name="exchange" size={18} /></span>
                    <span>{t('fx.exchangeLine', { from: fmt(x.fromAmount, x.fromCurrency), to: fmt(x.toAmount, x.toCurrency) })}</span>
                  </span>
                ),
                rate: <span class="mg-rate">{t('fx.rateLine', { rate: rateText(x.fromAmount, x.toAmount, dec) })}</span>,
              }))}
            />
            {avgs.length > 0 ? (
              <div class="fx-avgs">
                <h3 class="mg-sec-title">{t('fx.avgRates')}</h3>
                <ul class="fx-avg-list">
                  {avgs.map((x) => (
                    <li key={x.a + x.b} data-testid={`avg-${x.a}-${x.b}`}>{t('fx.avgLine', { from: x.a, to: x.b, rate: x.r.toFixed(4).replace('.', dec) })}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>

          <Card title={t('fx.transfers')} class="mg-table">
            <Table
              empty={t('fx.noTransfers')}
              columns={[
                { key: 'date', header: t('fx.col.date') },
                { key: 'amount', header: t('rec.amount'), align: 'right' },
              ]}
              rowProps={(i) => ({ key: transfersIn[i].id })}
              rows={transfersIn.map((x) => ({ date: x.date, amount: <span class="mg-amt in">{fmt(x.amount, x.currency)}</span> }))}
            />
          </Card>
        </div>

        <Card title={t('fx.calc')} class="mg-form-card fx-calc">
          <div class="mg-fields one">
            <AmountInput label={t('fx.sendAmount')} value={amount} onInput={setAmount} />
            <div class="mg-pair">
              <CurrencySelect label={t('fx.fromCurrency')} value={from} options={currencies} onChange={(c) => { setFromC(c); setRateIn(null); }} />
              <CurrencySelect label={t('fx.toCurrency')} value={to ?? ''} options={toOpts} onChange={(c) => { setToC(c); setRateIn(null); }} />
            </div>
            <div class="field">
              <label>
                <span>{t('fx.rate')}</span>
                <input type="text" inputMode="decimal" autoComplete="off" value={rateText_} onInput={(e) => setRateIn(e.currentTarget.value)} />
              </label>
            </div>
          </div>
          {!res && amount !== '' ? <p class="error" role="alert">{t('fx.invalid')}</p> : null}
          {res && to ? (
            <div class="fx-result" data-testid="calc">
              <dl class="fx-figures">
                <div>
                  <dt>{t('fx.converted')}</dt>
                  <dd><strong>{fmt(res.converted, to)}</strong></dd>
                </div>
                <div>
                  <dt>{t('fx.available')}</dt>
                  <dd><strong>{fmt(res.available, to)}</strong></dd>
                </div>
              </dl>
              <h3 class="mg-sec-title">{t('fx.dueRows')}</h3>
              {res.due.length === 0 ? <p class="mg-muted">{t('fx.noDue')}</p> : null}
              <ul class="fx-due">
                {res.due.map((d) => (
                  <li key={d.debtId + d.dueDate} data-testid={d.covered ? 'due-covered' : 'due-uncovered'}>
                    <span class="fx-due-text">{d.dueDate} · {d.name} · {fmt(d.amount, to)}</span>
                    <Badge tone={d.covered ? 'green' : 'coral'}>{d.covered ? t('fx.covered') : t('fx.uncovered')}</Badge>
                  </li>
                ))}
              </ul>
              {res.shortfall > 0 ? (
                <p class="fx-verdict bad">{t('fx.shortfall', { amount: fmt(res.shortfall, to) })}</p>
              ) : (
                <p class="fx-verdict good">{t('fx.surplus', { amount: fmt(res.surplus, to) })}</p>
              )}
            </div>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
