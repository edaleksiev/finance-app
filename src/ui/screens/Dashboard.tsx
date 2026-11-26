import { useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount } from '../../core/money';
import { todayISO } from '../../core/period';
import { balances, periodTotals } from '../../domain/balances';
import { debtProgress } from '../../domain/debts';
import { forecastEnd } from '../../domain/forecast';
import { pendingRecurring } from '../../domain/recurring';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { BackupReminder } from '../components/BackupReminder';
import { Bars } from '../components/Bars';
import { PeriodPicker, usePeriod } from '../components/PeriodPicker';
import { Progress } from '../components/Progress';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { lock } from '../store';

const enc = encodeURIComponent;

export function Dashboard(p: ScreenCtx & { spaceId: ID }) {
  const ctx = useCtx(p);
  const state = ctx?.engine.state(p.spaceId);
  const startDay = state?.meta?.periodStartDay ?? 1;
  const { per, shift, setShift, isCurrent } = usePeriod(startDay);
  const inflight = useRef(false);
  const [busyId, setBusyId] = useState<ID>('');
  const [err, setErr] = useState(false);
  if (!ctx || !state) return null;
  const { engine, session, numberFormat } = ctx;
  const fmt = (v: number, c: string) => formatAmount(v, c, numberFormat);
  const today = todayISO();
  const currencies = state.meta?.currencies ?? [];
  const members = state.meta?.members ?? [];
  const nameOf = (id: ID) => members.find((m) => m.userId === id)?.displayName ?? id;
  const bal = balances(state, isCurrent ? today : per.end);
  const pending = pendingRecurring(state, per).filter((r) => !r.paid);
  const debts = Object.values(state.debt).filter((d) => !d.closed);
  const base = `#/s/${enc(p.spaceId)}`;

  const pay = async (rec: (typeof pending)[number]['rec'], dueDate: string) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusyId(rec.id);
    setErr(false);
    try {
      const date = isCurrent && dueDate < today ? today : dueDate;
      await engine.record(p.spaceId, {
        op: 'put',
        type: 'tx',
        key: newId(),
        data: {
          kind: rec.kind,
          date,
          amount: rec.amount,
          currency: rec.currency,
          ...(rec.categoryId ? { categoryId: rec.categoryId } : {}),
          ...(rec.debtId ? { debtId: rec.debtId } : {}),
          note: rec.name,
          recurringId: rec.id,
          recurringPeriod: per.key,
          enteredBy: session.userId,
        },
      });
    } catch {
      setErr(true);
    } finally {
      inflight.current = false;
      setBusyId('');
    }
  };

  return (
    <main class="card">
      <div class="spread">
        <h1>{spaceName(state, p.spaceId)}</h1>
        <button type="button" class="secondary" onClick={() => lock()}>{t('common.lock')}</button>
      </div>
      <nav class="row" aria-label={t('dash.title')}>
        <a href={`${base}/add`}>{t('home.add')}</a>
        <a href={`${base}/tx`}>{t('home.list')}</a>
        <a href={`${base}/debts`}>{t('dash.debtsLink')}</a>
        <a href={`${base}/recurring`}>{t('dash.recurringLink')}</a>
        <a href={`${base}/categories`}>{t('dash.categories')}</a>
        <a href="#/spaces">{t('dash.spaces')}</a>
        <a href="#/settings">{t('settings.title')}</a>
      </nav>
      <BackupReminder />
      <PeriodPicker period={per} shift={shift} onShift={setShift} />

      {currencies.map((cur) => {
        const totals = periodTotals(state, per, cur);
        const items = Object.entries(totals.byCategory)
          .sort((a, b) => b[1] - a[1])
          .map(([id, value]) => {
            const c = state.category[id];
            return {
              id,
              value,
              label: c ? `${c.icon} ${c.name}` : t('tx.uncategorized'),
              color: c?.color ?? '#888888',
              text: fmt(value, cur),
              ...(c ? { href: `${base}/tx?category=${enc(id)}` } : {}),
            };
          });
        const fc = isCurrent ? forecastEnd(state, per, today, cur, startDay) : null;
        const memberRows = Object.entries(totals.byMember);
        return (
          <section key={cur} class="section" aria-label={t('dash.currencySection', { code: cur })}>
            {currencies.length > 1 ? <h2>{cur}</h2> : null}
            <div>
              <span class="lbl">{t('dash.balance')}</span>
              <div class="kpi">{fmt(bal[cur] ?? 0, cur)}</div>
            </div>
            {fc ? (
              <div class="note">
                <span class="lbl">{t('dash.forecast')}</span>
                <div class="kpi">{fmt(fc.projected, cur)}</div>
              </div>
            ) : null}
            <h3>{t('dash.spending')}</h3>
            {items.length === 0 ? <p class="note">{t('dash.noSpending')}</p> : <Bars items={items} />}
            {members.length > 1 && memberRows.length > 0 ? (
              <>
                <h3>{t('dash.members')}</h3>
                <ul class="list">
                  {memberRows.map(([id, v]) => (
                    <li key={id} class="spread">
                      <span>{nameOf(id)}</span>
                      <small>
                        {t('dash.in')}: {fmt(v.in, cur)} · {t('dash.spent')}: {fmt(v.spent, cur)}
                      </small>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        );
      })}

      {currencies.length > 1 ? (
        <p>
          <a href={`${base}/currency`}>{t('dash.currency')}</a>
        </p>
      ) : null}

      <section class="section">
        <h2>{t('dash.pending')}</h2>
        {err ? (
          <p class="error" role="alert">
            {t('add.saveFailed')}
          </p>
        ) : null}
        {pending.length === 0 ? <p class="note">{t('dash.noPending')}</p> : null}
        <ul class="list">
          {pending.map(({ rec, dueDate }) => (
            <li key={rec.id} class="spread" data-testid={`pending-${rec.id}`}>
              <span>
                {rec.name}
                <br />
                <small>
                  {t('dash.due', { date: dueDate })} · {fmt(rec.kind === 'expense' ? -rec.amount : rec.amount, rec.currency)}
                </small>
              </span>
              <button type="button" disabled={busyId === rec.id} onClick={() => void pay(rec, dueDate)}>
                {t('dash.paid')}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {debts.length > 0 ? (
        <section class="section">
          <h2>{t('dash.debts')}</h2>
          <ul class="list">
            {debts.map((d) => {
              const pr = debtProgress(state, d.id, today);
              return (
                <li key={d.id}>
                  <span>{t('dash.debtLine', { name: d.name, n: pr.remainingCount, amount: fmt(pr.remainingAmount, d.currency) })}</span>
                  <Progress label={d.name} value={pr.paidAmount} max={d.total} />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
