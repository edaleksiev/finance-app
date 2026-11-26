import { useEffect } from 'preact/hooks';
import { formatAmount, type Currency, type Minor } from '../../core/money';
import { periodOf, todayISO } from '../../core/period';
import { balances, periodTotals } from '../../domain/balances';
import { debtProgress } from '../../domain/debts';
import { forecastEnd } from '../../domain/forecast';
import { t } from '../../i18n';
import { spaceName, useCtx, userSpaceIds, type ScreenCtx } from '../ctx';
import { go } from '../router';

/** Admin only: one card per space the admin holds. Members are sent to their first space. */
export function Overview(p: ScreenCtx) {
  const ctx = useCtx(p);
  const isAdmin = !!ctx?.session.keyFile.adminSpaceId;
  const first = ctx ? userSpaceIds(ctx.session)[0] : undefined;
  useEffect(() => {
    if (ctx && !isAdmin) go(first ? `/s/${encodeURIComponent(first)}` : '/spaces');
  }, [!!ctx, isAdmin, first]);
  if (!ctx || !isAdmin) return null;
  const { engine, session, numberFormat } = ctx;
  const fmt = (v: Minor, c: Currency) => formatAmount(v, c, numberFormat);
  const today = todayISO();
  const debtTotals: Record<Currency, Minor> = {};

  const cards = userSpaceIds(session).map((id) => {
    const s = engine.state(id);
    const startDay = s.meta?.periodStartDay ?? 1;
    const per = periodOf(today, startDay);
    const bal = balances(s, today);
    const currencies = s.meta?.currencies ?? [];
    for (const d of Object.values(s.debt)) {
      if (d.closed) continue;
      debtTotals[d.currency] = (debtTotals[d.currency] ?? 0) + debtProgress(s, d.id, today).remainingAmount;
    }
    return {
      id,
      name: spaceName(s, id),
      rows: currencies.map((c) => ({
        c,
        balance: bal[c] ?? 0,
        spent: periodTotals(s, per, c).expense,
        pending: forecastEnd(s, per, today, c, startDay).pendingFixed,
      })),
    };
  });
  const debtEntries = Object.entries(debtTotals).filter(([, v]) => v > 0);

  return (
    <main class="card">
      <h1>{t('ov.title')}</h1>
      <a href="#/spaces">{t('dash.spaces')}</a>
      {cards.length === 0 ? <p class="note">{t('ov.noSpaces')}</p> : null}
      {cards.map((c) => (
        <section key={c.id} class="section" data-testid={`ov-${c.id}`}>
          <h2>
            <a href={`#/s/${encodeURIComponent(c.id)}`}>{c.name}</a>
          </h2>
          {c.rows.map((r) => (
            <dl key={r.c}>
              <div class="spread">
                <dt>{t('ov.balance')}</dt>
                <dd>{fmt(r.balance, r.c)}</dd>
              </div>
              <div class="spread">
                <dt>{t('ov.expense')}</dt>
                <dd>{fmt(r.spent, r.c)}</dd>
              </div>
              <div class="spread">
                <dt>{t('ov.pending')}</dt>
                <dd>{fmt(r.pending, r.c)}</dd>
              </div>
            </dl>
          ))}
        </section>
      ))}
      <section class="section" data-testid="ov-debt">
        <h2>{t('ov.debtTotal')}</h2>
        {debtEntries.length === 0 ? <p class="note">{t('ov.noDebt')}</p> : debtEntries.map(([c, v]) => <div key={c} class="kpi">{fmt(v, c)}</div>)}
      </section>
    </main>
  );
}
