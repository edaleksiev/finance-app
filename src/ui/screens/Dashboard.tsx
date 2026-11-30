import { useRef, useState } from 'preact/hooks';
import { recordPaid } from '../payDue';
import { formatAmount, type Currency, type Minor } from '../../core/money';
import { addDays, todayISO } from '../../core/period';
import { recent, remainingDebt, scopeBalances, scopeTotals, series, type Spaces } from '../../domain/aggregate';
import { balances } from '../../domain/balances';
import { dueList, primaryCurrency, type DueItem } from '../../domain/due';
import { carryOver, expectedLeft } from '../../domain/outlook';
import type { ID, SpaceState, Tx } from '../../domain/types';
import { t } from '../../i18n';
import { dayMonth, fmtDate, utc } from '../format';
import { BarPairs } from '../charts/BarPairs';
import { Donut } from '../charts/Donut';
import { BackupReminder } from '../components/BackupReminder';
import { useRangeState } from '../components/PeriodControl';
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
import { spaceHref } from '../shell/nav';
import { initials } from '../shell/TopBar';
import { setScope } from '../store';

const enc = encodeURIComponent;
const UPCOMING_DAYS = 30;
const UPCOMING_SHOWN = 6;
const RECENT_N = 8;
const AVATAR_TONES = ['var(--blue-text)', 'var(--purple-text)', 'var(--green-text)', 'var(--gold-text)', 'var(--coral-text)'];

type Range = 'period' | 'weeks' | 'year';

/** Monday of the ISO week of `iso`. */
const mondayOf = (iso: string) => addDays(iso, -((utc(iso).getUTCDay() + 6) % 7));

export function Dashboard(p: ScreenCtx) {
  const ctx = useCtx(p);
  const { spaceIds } = useScope(p.session);
  const bp = useBreakpoint();
  const [pick, setPick] = useState<Currency | null>(null);
  const [range, setRange] = useState<Range>('period');
  // the selected period (default: the current one; one space = its pay period, All = the calendar month) or custom dates
  const one = spaceIds.length === 1 ? spaceIds[0] : null;
  const startDay = (one && ctx?.engine.state(one).meta?.periodStartDay) || 1;
  const sel = useRangeState({ startDay });
  const inflight = useRef(false);
  const [busy, setBusy] = useState('');
  const [infoOpen, setInfoOpen] = useState(false);
  const [err, setErr] = useState(false);
  if (!ctx) return null;
  const { engine, session, numberFormat } = ctx;
  const fmt = (v: Minor, c: Currency) => formatAmount(v, c, numberFormat);
  const signed = (v: Minor, c: Currency) => (v > 0 ? '+' : '') + fmt(v, c);
  const today = todayISO();

  const sp: Spaces = spaceIds.map((id) => ({ id, state: engine.state(id) }));
  const single = sp.length === 1 ? sp[0] : null;
  const nameOf = (id: ID) => spaceName(engine.state(id), id);
  const per = sel.range;
  const periodLabel = sel.label;
  // short form for the chips and hints of a range other than the current period
  const rangeShort = !sel.custom && startDay <= 1 ? sel.label : `${dayMonth(per.start)} – ${dayMonth(per.end)}`;
  const withRange = (key: 'dash.stat.income' | 'dash.stat.expense') => t('dash.inRange', { what: t(key), range: rangeShort.replace(/ /g, '\u00a0').replace(/–/g, '–\u2060') }); // the range never wraps inside

  const bal = scopeBalances(sp, today);
  const currencies = Object.keys(bal);
  const primary = primaryCurrency(bal) ?? 'EUR';
  const cur = pick && currencies.includes(pick) ? pick : primary;
  const totals = scopeTotals(sp, per.start, per.end);
  const zero = { income: 0, expense: 0, savings: 0, byCategoryName: {} as Record<string, Minor> };
  const tot = totals[cur] ?? zero;
  const debt = remainingDebt(sp, today);
  const carry = carryOver(sp, per.start)[cur] ?? 0;
  // only for the current period: current balance - unpaid fixed payments/installments + unpaid fixed incomes due in it
  const expected = sel.isCurrent && sp.length > 0 ? expectedLeft(sp, per, today, cur).expected : null;
  const tone = (v: Minor) => (v > 0 ? ' pos' : v < 0 ? ' neg' : '');

  const add = () => go('/transactions?add=1');

  const pay = async (it: DueItem) => {
    const rec = it.recurring;
    if (!rec || !it.periodKey || inflight.current) return;
    inflight.current = true;
    setBusy(it.key);
    setErr(false);
    try {
      await recordPaid(engine, it, today, session.userId);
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

  // the weeks and year views end at the selected range (today for the current period)
  const anchor = sel.isCurrent || per.end > today ? today : per.end;
  const monthly = (from: string, to: string) => series(sp, from, to, 'month', cur).map((r) => ({ ...r, label: fmtDate(`${r.key}-01`, { month: 'short' }) }));
  const chartData = (() => {
    if (range === 'period') {
      const days = Math.round((utc(per.end).getTime() - utc(per.start).getTime()) / 86400000) + 1;
      if (days > 190) return monthly(per.start, per.end);
      if (days > 62) return series(sp, per.start, per.end, 'week', cur);
      return series(sp, per.start, per.end, 'day', cur).map((r) => ({ label: String(Number(r.label)), income: r.income, expense: r.expense }));
    }
    if (range === 'weeks') {
      const mon = mondayOf(anchor);
      return series(sp, addDays(mon, -49), addDays(mon, 6), 'week', cur);
    }
    return monthly(`${anchor.slice(0, 4)}-01-01`, anchor);
  })();
  const weeksSub = `${dayMonth(addDays(mondayOf(anchor), -49))} – ${dayMonth(addDays(mondayOf(anchor), 6))}`;
  const rangeSub = range === 'period' ? periodLabel : range === 'weeks' ? (sel.isCurrent ? t('dash.chart.weeks') : weeksSub) : anchor.slice(0, 4);

  const slices = Object.entries(tot.byCategoryName).map(([name, value]) => ({ label: name === 'uncategorized' ? t('tx.uncategorized') : name, value }));

  const periodHint = sel.isCurrent ? t('dash.stat.periodHint') : rangeShort;
  const heading = single ? nameOf(single.id) : t('dash.allSpaces');

  return (
    <div class="dash">
      <BackupReminder />
      <div class="dash-head">
        <div class="dash-head-text">
          <h2 class="dash-title">{heading}</h2>
          <p class="dash-period">
            <Icon name="calendar" size={16} />
            {periodLabel}
          </p>
        </div>
        <div class="dash-head-actions">
          {sel.control}
          {currencies.length > 1 ? (
            <Segmented label={t('dash.currencyPick')} value={cur} options={currencies.map((c) => ({ value: c, label: c }))} onChange={setPick} />
          ) : null}
          {spaceIds.length > 0 ? (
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
          {expected !== null ? (
            <p class="dash-hero-note" data-testid="expected-left">
              {t('dash.forecast')}
              <button
                type="button"
                class="dash-info"
                aria-label={t('dash.forecastInfo')}
                aria-expanded={infoOpen}
                aria-controls="dash-forecast-info"
                onClick={() => setInfoOpen((v) => !v)}
              >
                <Icon name="info" size={15} />
              </button>
              : <strong class={expected < 0 ? 'neg' : undefined}>{fmt(expected, cur)}</strong>
            </p>
          ) : null}
          {expected !== null && infoOpen ? (
            <p class="dash-hero-info" id="dash-forecast-info">
              {t('dash.forecastInfo')}
            </p>
          ) : null}
        </div>
        <div class="dash-hero-flows">
          <div class="dash-flow" data-testid="flow-income">
            <span class="dash-flow-icon in">
              <Icon name="income" size={18} />
            </span>
            <div>
              <div class="dash-flow-label">{sel.isCurrent ? t('dash.periodIncome') : withRange('dash.stat.income')}</div>
              <div class="dash-flow-value">{fmt(tot.income, cur)}</div>
            </div>
          </div>
          <div class="dash-flow" data-testid="flow-expense">
            <span class="dash-flow-icon out">
              <Icon name="expense" size={18} />
            </span>
            <div>
              <div class="dash-flow-label">{sel.isCurrent ? t('dash.periodExpense') : withRange('dash.stat.expense')}</div>
              <div class="dash-flow-value">{fmt(tot.expense, cur)}</div>
            </div>
          </div>
          <div class="dash-flow carry" data-testid="flow-carry">
            <span class="dash-flow-icon carry">
              <Icon name="transfer" size={18} />
            </span>
            <div>
              <div class="dash-flow-label">{t('dash.carryOver')}</div>
              <div class={`dash-flow-value${tone(carry)}`}>{signed(carry, cur)}</div>
            </div>
          </div>
        </div>
      </section>

      <div class="dash-stats" data-testid="stats">
        <div data-testid="stat-income">
          <StatCard label={t('dash.stat.income')} value={fmt(tot.income, cur)} hint={periodHint} tone="green" icon="income" />
        </div>
        <div data-testid="stat-expense">
          <StatCard label={t('dash.stat.expense')} value={fmt(tot.expense, cur)} hint={periodHint} tone="coral" icon="expense" />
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
                { value: 'period', label: t(sel.isCurrent ? 'dash.chart.period' : 'dash.chart.selected') },
                { value: 'weeks', label: t(sel.isCurrent ? 'dash.chart.weeks' : 'dash.chart.weeks8') },
                { value: 'year', label: t(sel.isCurrent ? 'dash.chart.year' : 'dash.chart.yearOf') },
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

    </div>
  );
}

function RecentRow(p: { tx: Tx; state: SpaceState; space: string | null; amount: string }) {
  const { tx } = p;
  const income = tx.kind === 'income';
  const cat = !income && tx.categoryId ? p.state.category[tx.categoryId] : undefined;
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
