import { useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount, type Currency, type Minor } from '../../core/money';
import { addDays, periodOf, todayISO, type Period } from '../../core/period';
import { recent, remainingDebt, scopeBalances, scopeTotals, series, type Spaces } from '../../domain/aggregate';
import { balances } from '../../domain/balances';
import { dueList, primaryCurrency, type DueItem } from '../../domain/due';
import { forecastEnd } from '../../domain/forecast';
import type { ID, SpaceState, Tx } from '../../domain/types';
import { getLang, t } from '../../i18n';
import { BarPairs } from '../charts/BarPairs';
import { Donut } from '../charts/Donut';
import { BackupReminder } from '../components/BackupReminder';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { useBreakpoint, useScope } from '../hooks';
import { Icon } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Empty } from '../kit/Empty';
import { Segmented } from '../kit/Segmented';
import { StatCard } from '../kit/StatCard';
import { go } from '../router';
import { spaceHref, spaceTarget, type NavEntry } from '../shell/nav';
import { SpaceChooser } from '../shell/SpaceChooser';
import { initials } from '../shell/TopBar';
import { setScope } from '../store';

const enc = encodeURIComponent;
const UPCOMING_DAYS = 30;
const UPCOMING_SHOWN = 6;
const RECENT_N = 8;
const AVATAR_TONES = ['var(--blue-text)', 'var(--purple-text)', 'var(--green-text)', 'var(--gold-text)', 'var(--coral-text)'];

type Range = 'period' | 'weeks' | 'year';

const locale = () => (getLang() === 'tr' ? 'tr-TR' : 'en-GB');
const utc = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fmtDate = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale(), { ...o, timeZone: 'UTC' }).format(utc(iso));
const dayMonth = (iso: string) => fmtDate(iso, { day: 'numeric', month: 'short' });
const monthYear = (iso: string) => fmtDate(iso, { month: 'long', year: 'numeric' });
/** Monday of the ISO week of `iso`. */
const mondayOf = (iso: string) => addDays(iso, -((utc(iso).getUTCDay() + 6) % 7));

/** The page's period: the pay period of a single space, otherwise the calendar month. */
function currentPeriod(today: string, startDay: number | null): { per: Period; label: string } {
  if (startDay === null || startDay <= 1) {
    const per = periodOf(today, 1);
    return { per, label: monthYear(per.start) };
  }
  const per = periodOf(today, startDay);
  return { per, label: t('dash.payPeriod', { range: `${dayMonth(per.start)} – ${dayMonth(per.end)}` }) };
}

export function Dashboard(p: ScreenCtx) {
  const ctx = useCtx(p);
  const { spaceIds } = useScope(p.session);
  const bp = useBreakpoint();
  const [pick, setPick] = useState<Currency | null>(null);
  const [range, setRange] = useState<Range>('period');
  const [choice, setChoice] = useState<NonNullable<NavEntry['choose']> | null>(null);
  const inflight = useRef(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState(false);
  if (!ctx) return null;
  const { engine, session, numberFormat } = ctx;
  const fmt = (v: Minor, c: Currency) => formatAmount(v, c, numberFormat);
  const signed = (v: Minor, c: Currency) => (v > 0 ? '+' : '') + fmt(v, c);
  const today = todayISO();

  const sp: Spaces = spaceIds.map((id) => ({ id, state: engine.state(id) }));
  const single = sp.length === 1 ? sp[0] : null;
  const nameOf = (id: ID) => spaceName(engine.state(id), id);
  const { per, label: periodLabel } = currentPeriod(today, single ? (single.state.meta?.periodStartDay ?? 1) : null);

  const bal = scopeBalances(sp, today);
  const currencies = Object.keys(bal);
  const primary = primaryCurrency(bal) ?? 'EUR';
  const cur = pick && currencies.includes(pick) ? pick : primary;
  const totals = scopeTotals(sp, per.start, per.end);
  const zero = { income: 0, expense: 0, savings: 0, byCategoryName: {} as Record<string, Minor> };
  const tot = totals[cur] ?? zero;
  const debt = remainingDebt(sp, today);
  const forecast =
    single && (single.state.meta?.currencies ?? []).includes(cur)
      ? forecastEnd(single.state, per, today, cur, single.state.meta?.periodStartDay ?? 1).projected
      : null;

  const addTarget = spaceTarget('add', spaceIds);
  const add = () => {
    if (addTarget?.href) go(addTarget.href.slice(1));
    else if (addTarget?.choose) setChoice(addTarget.choose);
  };

  const pay = async (it: DueItem) => {
    const rec = it.recurring;
    if (!rec || !it.periodKey || inflight.current) return;
    inflight.current = true;
    setBusy(it.key);
    setErr(false);
    try {
      await engine.record(it.spaceId, {
        op: 'put',
        type: 'tx',
        key: newId(),
        data: {
          kind: rec.kind,
          date: it.date < today ? today : it.date,
          amount: rec.amount,
          currency: rec.currency,
          ...(rec.categoryId ? { categoryId: rec.categoryId } : {}),
          ...(rec.debtId ? { debtId: rec.debtId } : {}),
          note: rec.name,
          recurringId: rec.id,
          recurringPeriod: it.periodKey,
          enteredBy: session.userId,
        },
      });
    } catch {
      setErr(true);
    } finally {
      inflight.current = false;
      setBusy('');
    }
  };

  // the hero leads with the chosen currency (default: the primary one); the rest are chips
  const others = currencies.filter((c) => c !== cur);
  const due = dueList(sp, today, UPCOMING_DAYS);
  const shownDue = due.slice(0, UPCOMING_SHOWN);
  const latest = recent(sp, RECENT_N);

  const chartData = (() => {
    if (range === 'period') return series(sp, per.start, per.end, 'day', cur).map((r) => ({ label: String(Number(r.label)), income: r.income, expense: r.expense }));
    if (range === 'weeks') {
      const mon = mondayOf(today);
      return series(sp, addDays(mon, -49), addDays(mon, 6), 'week', cur);
    }
    return series(sp, `${today.slice(0, 4)}-01-01`, today, 'month', cur).map((r) => ({ ...r, label: fmtDate(`${r.key}-01`, { month: 'short' }) }));
  })();
  const rangeSub = range === 'period' ? periodLabel : range === 'weeks' ? t('dash.chart.weeks') : today.slice(0, 4);

  const slices = Object.entries(tot.byCategoryName).map(([name, value]) => ({ label: name === 'uncategorized' ? t('tx.uncategorized') : name, value }));

  const heading = single ? nameOf(single.id) : t('dash.allSpaces');

  return (
    <div class="dash">
      <BackupReminder />
      <div class="dash-head">
        <div class="dash-head-text">
          <h2 class="dash-title">{heading}</h2>
          <p class="dash-period" data-testid="period">
            <Icon name="calendar" size={16} />
            {periodLabel}
          </p>
        </div>
        <div class="dash-head-actions">
          {currencies.length > 1 ? (
            <Segmented label={t('dash.currencyPick')} value={cur} options={currencies.map((c) => ({ value: c, label: c }))} onChange={setPick} />
          ) : null}
          {addTarget ? (
            <Button class="dash-add" onClick={add}>
              <Icon name="plus" size={18} />
              {t('home.add')}
            </Button>
          ) : null}
        </div>
      </div>

      <section class="k-card hero dash-hero" data-testid="hero" aria-label={t('dash.totalBalance')}>
        <div class="dash-hero-main">
          <div class="dash-hero-label">
            <Icon name="wallet" size={18} />
            {t('dash.totalBalance')}
          </div>
          <div class="dash-hero-amount" data-testid="hero-primary">
            {fmt(bal[cur] ?? 0, cur)}
          </div>
          {others.length > 0 ? (
            <ul class="dash-chips" data-testid="hero-chips" aria-label={t('dash.otherCurrencies')}>
              {others.map((c) => (
                <li key={c} class="dash-chip">
                  <span class="dash-chip-code">{c}</span>
                  {fmt(bal[c], c)}
                </li>
              ))}
            </ul>
          ) : null}
          {forecast !== null ? (
            <p class="dash-hero-note">
              {t('dash.forecast')}: <strong>{fmt(forecast, cur)}</strong>
            </p>
          ) : null}
        </div>
        <div class="dash-hero-flows">
          <div class="dash-flow">
            <span class="dash-flow-icon in">
              <Icon name="income" size={18} />
            </span>
            <div>
              <div class="dash-flow-label">{t('dash.periodIncome')}</div>
              <div class="dash-flow-value">{fmt(tot.income, cur)}</div>
            </div>
          </div>
          <div class="dash-flow">
            <span class="dash-flow-icon out">
              <Icon name="expense" size={18} />
            </span>
            <div>
              <div class="dash-flow-label">{t('dash.periodExpense')}</div>
              <div class="dash-flow-value">{fmt(tot.expense, cur)}</div>
            </div>
          </div>
        </div>
      </section>

      <div class="dash-stats" data-testid="stats">
        <div data-testid="stat-income">
          <StatCard label={t('dash.stat.income')} value={fmt(tot.income, cur)} hint={t('dash.stat.periodHint')} tone="green" icon="income" />
        </div>
        <div data-testid="stat-expense">
          <StatCard label={t('dash.stat.expense')} value={fmt(tot.expense, cur)} hint={t('dash.stat.periodHint')} tone="coral" icon="expense" />
        </div>
        <div data-testid="stat-savings">
          <StatCard label={t('dash.stat.savings')} value={fmt(tot.savings, cur)} hint={t('dash.stat.savingsHint')} tone="blue" icon="wallet" />
        </div>
        <div data-testid="stat-loans">
          <StatCard label={t('dash.stat.loans')} value={fmt(debt[cur] ?? 0, cur)} hint={t('dash.stat.loansHint')} tone="purple" icon="loans" />
        </div>
      </div>

      <div class="dash-row dash-row-charts">
        <Card
          title={t('dash.chart.title')}
          subtitle={rangeSub}
          class="dash-chart"
          testId="chart"
          action={
            <Segmented
              label={t('dash.chart.range')}
              value={range}
              onChange={setRange}
              options={[
                { value: 'period', label: t('dash.chart.period') },
                { value: 'weeks', label: t('dash.chart.weeks') },
                { value: 'year', label: t('dash.chart.year') },
              ]}
            />
          }
        >
          <BarPairs data={chartData} currency={cur} format={numberFormat} height={bp === 'phone' ? 200 : 240} />
        </Card>
        <Card title={t('dash.breakdown')} subtitle={periodLabel} class="dash-breakdown" testId="breakdown">
          <Donut slices={slices} centerLabel={t('dash.breakdownCenter')} centerValue={fmt(tot.expense, cur)} currency={cur} format={numberFormat} />
        </Card>
      </div>

      <div class="dash-row dash-row-lists">
        <Card title={t('dash.spacesTitle')} subtitle={t('dash.spacesSub')} class="dash-spaces" testId="spaces">
          {sp.length === 0 ? (
            <Empty icon="people" text={t('ov.noSpaces')} />
          ) : (
            <ul class="dash-list">
              {sp.map(({ id, state }) => {
                const base = state.meta?.baseCurrency ?? primary;
                const members = state.meta?.members ?? [];
                const active = !!single && single.id === id;
                return (
                  <li key={id}>
                    <button type="button" class={`dash-space${active ? ' on' : ''}`} data-space={id} aria-pressed={active} onClick={() => setScope({ kind: 'space', spaceId: id })}>
                      <span class="dash-space-mark" aria-hidden="true">
                        <Icon name={state.meta?.kind === 'shared' ? 'people' : 'wallet'} size={18} />
                      </span>
                      <span class="dash-space-text">
                        <span class="dash-space-name">{nameOf(id)}</span>
                        <span class="dash-avatars">
                          {members.slice(0, 4).map((m, i) => (
                            <span key={m.userId} class="dash-avatar" style={{ background: AVATAR_TONES[i % AVATAR_TONES.length] }} title={m.displayName}>
                              {initials(m.displayName)}
                            </span>
                          ))}
                          {members.length > 4 ? <span class="dash-avatar more">+{members.length - 4}</span> : null}
                        </span>
                      </span>
                      <span class="dash-space-bal">{fmt(balances(state, today)[base] ?? 0, base)}</span>
                      <Icon name="chevronRight" size={18} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title={t('dash.upcoming')} subtitle={t('dash.upcomingSub')} class="dash-upcoming" testId="upcoming">
          {err ? (
            <p class="error" role="alert">
              {t('add.saveFailed')}
            </p>
          ) : null}
          {due.length === 0 ? (
            <Empty icon="calendar" text={t('dash.noUpcoming')} />
          ) : (
            <ul class="dash-list">
              {shownDue.map((it) => {
                const overdue = it.date < today;
                return (
                  <li key={it.key} class="dash-due" data-testid={`due-${it.key}`}>
                    <span class={`dash-date${overdue ? ' late' : ''}`} aria-hidden="true">
                      <strong>{fmtDate(it.date, { day: 'numeric' })}</strong>
                      <small>{fmtDate(it.date, { month: 'short' })}</small>
                    </span>
                    <span class="dash-due-text">
                      <span class="dash-due-name">
                        {it.name}
                        {overdue ? <Badge tone="coral">{t('dash.overdue')}</Badge> : null}
                      </span>
                      <span class="dash-meta">
                        <span class="sr-only">{dayMonth(it.date)} </span>
                        {[it.kind === 'installment' ? t('dash.installment') : t(it.kindIncome ? 'tx.type.income' : 'dash.recurringKind'), single ? null : nameOf(it.spaceId)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span class={`dash-amt${it.kindIncome ? ' in' : ''}`}>{fmt(it.kindIncome ? it.amount : -it.amount, it.currency)}</span>
                    {it.kind === 'recurring' ? (
                      <Button variant="outline" class="dash-due-act" disabled={busy === it.key} onClick={() => void pay(it)}>
                        {t('dash.paid')}
                      </Button>
                    ) : (
                      <a class="k-btn ghost dash-due-act" href={`${spaceHref(it.spaceId, 'debts')}?id=${enc(it.debtId ?? '')}`}>
                        {t('dash.viewLoan')}
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {due.length > UPCOMING_SHOWN ? (
            <a class="dash-more" href="#/calendar">
              {t('dash.moreDue', { n: due.length - UPCOMING_SHOWN })}
            </a>
          ) : null}
        </Card>
      </div>

      <Card
        title={t('dash.recent')}
        class="dash-recent"
        testId="recent"
        action={
          <a class="k-btn ghost" href="#/transactions">
            {t('dash.viewAll')}
          </a>
        }
      >
        {latest.length === 0 ? (
          <Empty icon="transactions" text={t('dash.noRecent')} />
        ) : (
          <ul class={`dash-list dash-tx-list${single ? ' one' : ''}`}>
            <li class="dash-tx dash-tx-head" aria-hidden="true">
              <span>{t('dash.col.item')}</span>
              <span>{t('dash.col.category')}</span>
              {single ? null : <span>{t('dash.col.space')}</span>}
              <span>{t('dash.col.date')}</span>
              <span>{t('dash.col.amount')}</span>
            </li>
            {latest.map(({ spaceId, tx }) => (
              <RecentRow key={`${spaceId}:${tx.id}`} tx={tx} state={engine.state(spaceId)} space={single ? null : nameOf(spaceId)} amount={signed(tx.kind === 'income' ? tx.amount : -tx.amount, tx.currency)} />
            ))}
          </ul>
        )}
      </Card>

      <SpaceChooser phone={bp === 'phone'} choice={choice} engine={engine} onClose={() => setChoice(null)} />
    </div>
  );
}

function RecentRow(p: { tx: Tx; state: SpaceState; space: string | null; amount: string }) {
  const { tx } = p;
  const cat = tx.categoryId ? p.state.category[tx.categoryId] : undefined;
  const income = tx.kind === 'income';
  const catName = cat?.name ?? (income ? t('tx.type.income') : t('tx.uncategorized'));
  const title = tx.note?.trim() || catName;
  const date = dayMonth(tx.date);
  const meta = [title === catName ? null : catName, p.space, date].filter(Boolean).join(' · ');
  return (
    <li class="dash-tx" data-testid={`recent-${tx.id}`}>
      <span class="dash-tx-main">
        <span
          class={`dash-tx-icon${income ? ' in' : ''}`}
          style={cat?.color ? { background: `color-mix(in srgb, ${cat.color} 16%, var(--card))` } : undefined}
          aria-hidden="true"
        >
          {cat?.icon ? <span class="dash-tx-emoji">{cat.icon}</span> : <Icon name={income ? 'income' : 'expense'} size={18} />}
        </span>
        <span class="dash-tx-text">
          <span class="dash-tx-title">{title}</span>
          <span class="dash-meta">{meta}</span>
        </span>
      </span>
      {/* wide screens: the same facts as table columns (the meta line above is hidden there) */}
      <span class="dash-tx-col" aria-hidden="true">{catName}</span>
      {p.space !== null ? <span class="dash-tx-col" aria-hidden="true">{p.space}</span> : null}
      <span class="dash-tx-col" aria-hidden="true">{date}</span>
      <span class={`dash-amt${income ? ' in' : ''}`}>{p.amount}</span>
    </li>
  );
}
