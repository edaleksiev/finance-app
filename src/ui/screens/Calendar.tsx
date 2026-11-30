import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAmount, type Currency, type Minor, type NumberFormat } from '../../core/money';
import { addDays, todayISO } from '../../core/period';
import { dayEntries, type Spaces } from '../../domain/aggregate';
import { dueList, type DueItem } from '../../domain/due';
import type { ID, SpaceState, Tx } from '../../domain/types';
import { t } from '../../i18n';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { dayMonth, fmtDate, monthYear, utc } from '../format';
import { useScope } from '../hooks';
import { Icon } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Empty } from '../kit/Empty';
import { Segmented } from '../kit/Segmented';
import { recordPaid } from '../payDue';
import { go, useRoute } from '../router';
import { spaceHref } from '../shell/nav';
import { deviceCache, getState } from '../store';
import { validDate } from './TxForm';

export type CalView = 'month' | 'week' | 'day';
const VIEWS: CalView[] = ['month', 'week', 'day'];
const isView = (v: unknown): v is CalView => typeof v === 'string' && (VIEWS as string[]).includes(v);
const enc = encodeURIComponent;
/** due chips in a month cell; items in a week row */
const CELL_CHIPS = 2;
const WEEK_CHIPS = 5;

// ---------- view preference: memory only, also `ui:calView` in IdbCache on a trusted device ----------

const VIEW_KEY = 'ui:calView';
let viewPref: CalView | null = null;
let viewLoaded = false;
const viewSubs = new Set<(v: CalView | null) => void>();

/** Device storage only after the device type was chosen, and only on a trusted device. */
function viewStorage() {
  const s = getState();
  return s.configured && s.settings.mode === 'trusted' ? deviceCache() : null;
}

function setViewPref(v: CalView): void {
  viewPref = v;
  for (const f of [...viewSubs]) f(v);
}

function useCalView(): [CalView | null, (v: CalView) => void] {
  const [v, setV] = useState(viewPref);
  useEffect(() => {
    viewSubs.add(setV);
    setV(viewPref);
    if (!viewLoaded) {
      viewLoaded = true;
      const dc = viewStorage();
      if (dc) {
        dc.get<unknown>(VIEW_KEY)
          .then((x) => {
            if (isView(x) && viewPref === null) setViewPref(x);
          })
          .catch(() => undefined);
      }
    }
    return () => {
      viewSubs.delete(setV);
    };
  }, []);
  const change = (next: CalView) => {
    setViewPref(next);
    const dc = viewStorage();
    if (dc) void dc.set(VIEW_KEY, next).catch(() => undefined);
  };
  return [v, change];
}

export function resetCalViewForTests(): void {
  viewPref = null;
  viewLoaded = false;
}

// ---------- dates (ISO calendar days, no time zones) ----------

const dow = (iso: string) => (utc(iso).getUTCDay() + 6) % 7; // Monday = 0
const mondayOf = (iso: string) => addDays(iso, -dow(iso));
const daysBetween = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000);
const firstOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`;
function shiftMonth(iso: string, n: number): string {
  const [y, m] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
const lastOfMonth = (iso: string) => addDays(shiftMonth(iso, 1), -1);
const longDate = (iso: string) => fmtDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });

// ---------- amounts ----------

/** Currencies in a stable order: EUR first, then alphabetical (never by amount). */
const curOrder = (a: string, b: string) => (a === b ? 0 : a === 'EUR' ? -1 : b === 'EUR' ? 1 : a < b ? -1 : 1);

/** Whole units for the small cells: "+2.930 €", "-300 ₺", "+120k €". */
function compact(v: Minor, cur: Currency, f: NumberFormat): string {
  const sym = formatAmount(0, cur, f).split(' ').pop() ?? cur;
  const units = Math.round(Math.abs(v) / 100);
  if (units === 0 && v !== 0) return (v > 0 ? '+' : '') + formatAmount(v, cur, f); // "+0,40 €"
  const body = units >= 100_000 ? `${Math.round(units / 1000)}k` : f.group ? String(units).replace(/\B(?=(\d{3})+(?!\d))/g, f.group) : String(units);
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${body} ${sym}`;
}

interface Day {
  txs: { spaceId: ID; tx: Tx }[];
  due: DueItem[];
  net: [Currency, Minor][];
  income: boolean;
  expense: boolean;
  late: boolean;
}

export function Calendar(p: ScreenCtx) {
  const ctx = useCtx(p);
  const route = useRoute();
  const { spaceIds } = useScope(p.session);
  const [pref, choosePref] = useCalView();
  const inflight = useRef(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState(false);
  const focusDay = useRef<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  // keyboard moves: focus follows the selection once the new hash has rendered
  useEffect(() => {
    const d = focusDay.current;
    if (!d) return;
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-day="${d}"]`);
    if (el) {
      el.focus();
      focusDay.current = null;
    }
  });
  if (!ctx) return null;
  const { engine, session, numberFormat } = ctx;
  const fmt = (v: Minor, c: Currency) => formatAmount(v, c, numberFormat);
  const today = todayISO();

  // ---- state from the URL: ?view=month|week|day&date=YYYY-MM-DD&day=YYYY-MM-DD
  const q = route.query;
  const view: CalView = isView(q.view) ? q.view : (pref ?? 'month');
  const qDate = q.date && validDate(q.date) ? q.date : '';
  const qDay = q.day && validDate(q.day) ? q.day : '';
  const anchor = qDate || qDay || today;
  const sel = view === 'day' ? anchor : qDay || anchor;

  const link = (o: { view?: CalView; date?: string; day?: string }) => {
    const s = new URLSearchParams();
    const v = o.view ?? (isView(q.view) ? q.view : undefined);
    if (v) s.set('view', v);
    if (o.date) s.set('date', o.date);
    if (o.day) s.set('day', o.day);
    const str = s.toString();
    go('/calendar' + (str ? '?' + str : ''));
  };

  // ---- visible range
  let from: string;
  let to: string;
  if (view === 'month') {
    from = mondayOf(firstOfMonth(anchor));
    to = addDays(mondayOf(lastOfMonth(anchor)), 6);
  } else if (view === 'week') {
    from = mondayOf(anchor);
    to = addDays(from, 6);
  } else {
    from = anchor;
    to = anchor;
  }
  const lo = sel < from ? sel : from;
  const hi = sel > to ? sel : to;

  // ---- data: transactions per day; due items with the dashboard's rule (overdue only within 30 days)
  const sp: Spaces = spaceIds.map((id) => ({ id, state: engine.state(id) }));
  const single = sp.length === 1;
  const states = new Map<ID, SpaceState>(sp.map((s) => [s.id, s.state]));
  const nameOf = (id: ID) => spaceName(states.get(id) ?? engine.state(id), id);
  const entries = dayEntries(sp, lo, hi);
  const dues = dueList(sp, today, Math.max(0, daysBetween(today, hi))).filter((d) => d.date >= lo && d.date <= hi);
  const days: Record<string, Day> = {};
  const dayOf = (d: string): Day => {
    if (days[d]) return days[d];
    const txs = entries[d]?.txs ?? [];
    const due = dues.filter((x) => x.date === d);
    const net: Record<Currency, Minor> = {};
    for (const { tx } of txs) net[tx.currency] = (net[tx.currency] ?? 0) + (tx.kind === 'income' ? tx.amount : -tx.amount);
    txs.sort((a, b) => (a.tx.kind !== b.tx.kind ? (a.tx.kind === 'income' ? -1 : 1) : a.tx.id < b.tx.id ? -1 : 1));
    return (days[d] = {
      txs,
      due,
      net: Object.entries(net)
        .filter(([, v]) => v !== 0) // an exact zero net is not shown
        .sort(([a], [b]) => curOrder(a, b)),
      income: txs.some((x) => x.tx.kind === 'income'),
      expense: txs.some((x) => x.tx.kind === 'expense'),
      late: d < today && due.length > 0,
    });
  };

  const ariaOf = (d: string) => {
    const x = dayOf(d);
    const parts = [longDate(d)];
    if (x.txs.length) parts.push(x.txs.length === 1 ? t('cal.oneTx') : t('cal.nTx', { n: x.txs.length }));
    if (x.due.length) parts.push(t('cal.nDue', { n: x.due.length }));
    if (x.late) parts.push(t('cal.overdueAria'));
    return parts.join(', ');
  };

  // ---- selection and navigation
  const select = (d: string) => {
    if (view === 'month') link({ date: d.slice(0, 7) === anchor.slice(0, 7) ? qDate || undefined : d, day: d });
    else if (view === 'week') link({ date: d >= from && d <= to ? qDate || undefined : d, day: d });
    else link({ date: d });
  };
  const move = (d: string, by: number) => {
    const next = addDays(d, by);
    focusDay.current = next;
    select(next);
  };
  const onKey = (d: string) => (e: KeyboardEvent) => {
    const step: Record<string, number> =
      view === 'month' ? { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } : { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 };
    const by = step[e.key];
    if (by === undefined) return;
    e.preventDefault();
    move(d, by);
  };
  const shift = (n: -1 | 1) => {
    if (view === 'month') {
      const first = shiftMonth(anchor, n);
      link({ date: first, day: first.slice(0, 7) === today.slice(0, 7) ? today : undefined });
    } else if (view === 'week') link({ date: addDays(anchor, 7 * n), day: addDays(sel, 7 * n) });
    else link({ date: addDays(anchor, n) });
  };
  const changeView = (v: CalView) => {
    choosePref(v);
    const keep = sel === today ? undefined : sel;
    link({ view: v, date: keep, day: v === 'day' ? undefined : keep });
  };

  const label =
    view === 'month'
      ? monthYear(anchor)
      : view === 'week'
        ? `${dayMonth(from)} – ${fmtDate(to, { day: 'numeric', month: 'short', year: 'numeric' })}`
        : fmtDate(anchor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  // ---- Paid (recurring due items)
  const pay = async (it: DueItem) => {
    if (inflight.current) return;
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

  // ---- pieces
  const nets = (x: Day) =>
    x.net.length > 0 ? (
      <span class="cal-nets">
        {x.net.map(([c, v]) => (
          <span key={c} class={`cal-net${v > 0 ? ' in' : v < 0 ? ' out' : ''}`}>
            {compact(v, c, numberFormat)}
          </span>
        ))}
      </span>
    ) : null;
  const dots = (x: Day) =>
    x.income || x.expense || x.due.length ? (
      <span class="cal-dots" aria-hidden="true">
        {x.income ? <span class="cal-dot in" /> : null}
        {x.expense ? <span class="cal-dot out" /> : null}
        {x.due.length ? <span class={`cal-dot due${x.late ? ' late' : ''}`} /> : null}
      </span>
    ) : null;
  const dueChip = (it: DueItem) => (
    <span key={it.key} class={`cal-chip${it.date < today ? ' late' : ''}`}>
      <span class="cal-chip-name">{it.name}</span>
    </span>
  );
  const cellClass = (d: string, extra = '') =>
    `${extra}${d === today ? ' today' : ''}${d === sel ? ' sel' : ''}${dayOf(d).txs.length || dayOf(d).due.length ? ' has' : ''}`;

  const weekdays = Array.from({ length: 7 }, (_, i) => addDays('2026-11-23', i)); // a Monday
  const monthGrid = () => {
    const cells: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) cells.push(d);
    const focusable = cells.includes(sel) ? sel : firstOfMonth(anchor);
    const month = anchor.slice(0, 7);
    return (
      <section class="k-card cal-card" data-testid="cal-grid">
        <div class="cal-weekdays" aria-hidden="true">
          {weekdays.map((d) => (
            <span key={d} data-testid="cal-weekday">
              {fmtDate(d, { weekday: 'short' })}
            </span>
          ))}
        </div>
        <div class="cal-grid" ref={gridRef} role="group" aria-label={t('cal.grid', { month: label })}>
          {cells.map((d) => {
            const x = dayOf(d);
            const extra = x.due.length - CELL_CHIPS;
            return (
              <button
                key={d}
                type="button"
                class={cellClass(d, `cal-cell${d.slice(0, 7) !== month ? ' out' : ''}`)}
                data-day={d}
                aria-label={ariaOf(d)}
                aria-pressed={d === sel}
                aria-current={d === today ? 'date' : undefined}
                tabIndex={d === focusable ? 0 : -1}
                onClick={() => select(d)}
                onKeyDown={onKey(d)}
              >
                <span class="cal-num">{Number(d.slice(8))}</span>
                {dots(x)}
                <span class="cal-cell-body" aria-hidden="true">
                  {nets(x)}
                  {x.due.length ? (
                    <span class="cal-chips">
                      {x.due.slice(0, CELL_CHIPS).map(dueChip)}
                      {extra > 0 ? <span class="cal-more">+{extra}</span> : null}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
        <Legend kind="dots" />
        <Legend kind="cells" />
      </section>
    );
  };

  const weekList = () => {
    const list: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) list.push(d);
    return (
      <section class="k-card cal-card" data-testid="cal-grid">
        <div class="cal-week" ref={gridRef} role="group" aria-label={label}>
          {list.map((d) => {
            const x = dayOf(d);
            const items = [
              ...x.due.map((it) => dueChip(it)),
              ...x.txs.map(({ spaceId, tx }) => {
                const st = states.get(spaceId) ?? engine.state(spaceId);
                const cat = tx.kind !== 'income' && tx.categoryId ? st.category[tx.categoryId] : undefined;
                const name = tx.note?.trim() || cat?.name || (tx.kind === 'income' ? t('tx.type.income') : t('tx.uncategorized'));
                return (
                  <span key={`${spaceId}:${tx.id}`} class={`cal-chip tx ${tx.kind === 'income' ? 'in' : 'out'}`}>
                    <span class="cal-chip-name">{name}</span>
                    <span class="cal-chip-amt">{compact(tx.kind === 'income' ? tx.amount : -tx.amount, tx.currency, numberFormat)}</span>
                  </span>
                );
              }),
            ];
            const extra = items.length - WEEK_CHIPS;
            return (
              <button
                key={d}
                type="button"
                class={cellClass(d, 'cal-wrow')}
                data-day={d}
                aria-label={ariaOf(d)}
                aria-pressed={d === sel}
                aria-current={d === today ? 'date' : undefined}
                tabIndex={d === sel || (!list.includes(sel) && d === from) ? 0 : -1}
                onClick={() => select(d)}
                onKeyDown={onKey(d)}
              >
                <span class="cal-wdate" aria-hidden="true">
                  <small>{fmtDate(d, { weekday: 'short' })}</small>
                  <strong>{Number(d.slice(8))}</strong>
                </span>
                <span class="cal-witems" aria-hidden="true">
                  {items.length ? items.slice(0, WEEK_CHIPS) : <span class="cal-wnone">—</span>}
                  {extra > 0 ? <span class="cal-more">+{extra}</span> : null}
                </span>
                <span class="cal-wnet" aria-hidden="true">
                  {nets(x)}
                </span>
              </button>
            );
          })}
        </div>
        <Legend kind="cells" />
      </section>
    );
  };

  // ---- the selected day's panel
  const sd = dayOf(sel);
  const panel = (
    <section class="k-card cal-panel" data-testid="cal-panel">
      <header class="k-card-head">
        <div>
          <h2 class="k-card-title">{longDate(sel)}</h2>
          <p class="k-card-sub">{fmtDate(sel, { weekday: 'long' })}</p>
        </div>
        {sd.net.length ? (
          <div class="cal-panel-net" role="group" aria-label={t('cal.dayTotal')}>
            {sd.net.map(([c, v]) => (
              <span key={c} class={`cal-net${v > 0 ? ' in' : v < 0 ? ' out' : ''}`}>
                {(v > 0 ? '+' : '') + fmt(v, c)}
              </span>
            ))}
          </div>
        ) : null}
      </header>
      {err ? (
        <p class="error" role="alert">
          {t('add.saveFailed')}
        </p>
      ) : null}
      {sd.txs.length === 0 && sd.due.length === 0 ? (
        <Empty icon="calendar" text={t('cal.empty')} />
      ) : (
        <>
          {sd.due.length ? (
            <>
              <h3 class="cal-sec">{t('cal.dueTitle')}</h3>
              <ul class="dash-list cal-list">
                {sd.due.map((it) => {
                  const late = it.date < today;
                  return (
                    <li key={it.key} class="cal-item due" data-testid={`cal-due-${it.key}`}>
                      <span class={`cal-item-icon due${late ? ' late' : ''}`} aria-hidden="true">
                        <Icon name={it.kind === 'installment' ? 'loans' : 'recurring'} size={18} />
                      </span>
                      <span class="cal-item-text">
                        <span class="cal-item-title">
                          <span class="cal-item-name">{it.name}</span>
                          {late ? <Badge tone="coral">{t('dash.overdue')}</Badge> : null}
                        </span>
                        <span class="cal-item-meta">
                          <span>{it.kind === 'installment' ? t('dash.installment') : t(it.kindIncome ? 'tx.type.income' : 'dash.recurringKind')}</span>
                          {single ? null : <span class="txp-chip">{nameOf(it.spaceId)}</span>}
                        </span>
                      </span>
                      <span class={`dash-amt cal-item-amt${it.kindIncome ? ' in' : ''}`}>{fmt(it.kindIncome ? it.amount : -it.amount, it.currency)}</span>
                      {it.kind === 'recurring' ? (
                        <Button variant="outline" class="cal-item-act" disabled={busy === it.key} onClick={() => void pay(it)}>
                          {t('dash.paid')}
                        </Button>
                      ) : (
                        <a class="k-btn ghost cal-item-act" href={`${spaceHref(it.spaceId, 'debts')}?id=${enc(it.debtId ?? '')}`}>
                          {t('dash.viewLoan')}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
          {sd.txs.length ? (
            <>
              <h3 class="cal-sec">{t('cal.txTitle')}</h3>
              <ul class="dash-list cal-list">
                {sd.txs.map(({ spaceId, tx }) => {
                  const st = states.get(spaceId) ?? engine.state(spaceId);
                  const cat = tx.kind !== 'income' && tx.categoryId ? st.category[tx.categoryId] : undefined;
                  const income = tx.kind === 'income';
                  const catName = cat?.name ?? (income ? t('tx.type.income') : t('tx.uncategorized'));
                  const title = tx.note?.trim() || catName;
                  const v = income ? tx.amount : -tx.amount;
                  return (
                    <li key={`${spaceId}:${tx.id}`} class="cal-item" data-testid={`cal-tx-${tx.id}`}>
                      <span
                        class={`dash-tx-icon cal-item-icon${income ? ' in' : ''}`}
                        style={cat?.color ? { background: `color-mix(in srgb, ${cat.color} 16%, var(--card))` } : undefined}
                        aria-hidden="true"
                      >
                        {cat?.icon ? <span class="dash-tx-emoji">{cat.icon}</span> : <Icon name={income ? 'income' : 'expense'} size={18} />}
                      </span>
                      <span class="cal-item-text">
                        <span class="cal-item-title">
                          <span class="cal-item-name">{title}</span>
                        </span>
                        <span class="cal-item-meta">
                          {title !== catName ? <span>{catName}</span> : null}
                          {single ? null : <span class="txp-chip">{nameOf(spaceId)}</span>}
                        </span>
                      </span>
                      <span class={`dash-amt cal-item-amt${income ? ' in' : ''}`}>{(v > 0 ? '+' : '') + fmt(v, tx.currency)}</span>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </>
      )}
      <div class="cal-actions">
        <a class="k-btn primary" href={`#/transactions?add=1&date=${sel}`}>
          <Icon name="plus" size={18} />
          {t('cal.addOnDay')}
        </a>
        <a class="k-btn outline" href={`#/transactions?date=${sel}`}>
          <Icon name="transactions" size={18} />
          {t('cal.showInTx')}
        </a>
      </div>
    </section>
  );

  // header summary: what the visible range holds
  let nTx = 0;
  let nDue = 0;
  // month view: the month's own days (not the neighbours' days that fill its first and last week)
  const sumFrom = view === 'month' ? firstOfMonth(anchor) : from;
  const sumTo = view === 'month' ? lastOfMonth(anchor) : to;
  for (let d = sumFrom; d <= sumTo; d = addDays(d, 1)) {
    nTx += dayOf(d).txs.length;
    nDue += dayOf(d).due.length;
  }
  const summary = [nTx === 1 ? t('cal.oneTx') : t('cal.nTx', { n: nTx }), t('cal.nDue', { n: nDue })].join(' · ');

  return (
    <div class={`dash cal cal-${view}`}>
      <div class="dash-head cal-head">
        <div class="dash-head-text">
          <h2 class="dash-title">{single ? nameOf(sp[0].id) : t('dash.allSpaces')}</h2>
          <p class="dash-period">
            <Icon name="calendar" size={16} />
            {summary}
          </p>
        </div>
        <div class="dash-head-actions cal-head-actions">
          <Segmented label={t('cal.view')} value={view} onChange={changeView} class="cal-views" options={VIEWS.map((v) => ({ value: v, label: t(`cal.${v}` as const) }))} />
          <div class="cal-navrow">
            <Button variant="outline" class="cal-today" onClick={() => link({})}>
              {t('cal.today')}
            </Button>
            <div class="txp-nav cal-nav">
              <button type="button" class="k-icon-btn" aria-label={t('cal.prev')} onClick={() => shift(-1)}>
                <Icon name="chevronLeft" />
              </button>
              <span class="txp-nav-label cal-label" data-testid="cal-label" aria-live="polite">
                {label}
              </span>
              <button type="button" class="k-icon-btn" aria-label={t('cal.next')} onClick={() => shift(1)}>
                <Icon name="chevronRight" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="cal-body">
        {view === 'month' ? monthGrid() : view === 'week' ? weekList() : null}
        {panel}
      </div>
    </div>
  );
}

/** Phone month cells show dots; wider cells (and week rows) show coloured nets and due chips. */
function Legend(p: { kind: 'dots' | 'cells' }) {
  const items =
    p.kind === 'dots'
      ? [
          [<span class="cal-dot in" />, t('cal.legendIncome')],
          [<span class="cal-dot out" />, t('cal.legendExpense')],
          [<span class="cal-dot due" />, t('cal.legendDue')],
          [<span class="cal-dot due late" />, t('cal.legendOverdue')],
        ]
      : [
          [<span class="cal-lg-net in">+</span>, t('cal.legendIncome')],
          [<span class="cal-lg-net out">−</span>, t('cal.legendExpense')],
          [<span class="cal-chip cal-lg-chip" />, t('cal.legendDue')],
          [<span class="cal-chip cal-lg-chip late" />, t('cal.legendOverdue')],
        ];
  return (
    <ul class={`cal-legend ${p.kind}`} aria-label={t('cal.legend')} data-testid={`cal-legend-${p.kind}`}>
      {items.map(([mark, text], i) => (
        <li key={i}>
          <span class="cal-lg-mark" aria-hidden="true">
            {mark}
          </span>
          {text}
        </li>
      ))}
    </ul>
  );
}
