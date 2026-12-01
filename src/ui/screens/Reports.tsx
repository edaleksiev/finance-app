import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAmount, type Currency, type Minor, type NumberFormat } from '../../core/money';
import { todayISO, type Period } from '../../core/period';
import { scopeBalances, scopeTotals, series, type ScopeTotals, type Spaces } from '../../domain/aggregate';
import { primaryCurrency } from '../../domain/due';
import {
  RANGE_KINDS, bucketFor, categoryRows, checkCustom, deltaPct, memberRows, minOffset, monthSlices, parseOffset, presetRange, previousRange, shiftedRange, rangeDays, yearOverYear,
  type Bucket, type CategoryRow, type CustomError, type DateRange, type RangeKind,
} from '../../domain/reports';
import type { ID } from '../../domain/types';
import { exportExcelSpaces } from '../../export/excel';
import { t, type MsgKey } from '../../i18n';
import { BarPairs, type BarPair } from '../charts/BarPairs';
import { Donut } from '../charts/Donut';
import { LineCompare, type LinePoint } from '../charts/LineCompare';
import { spaceName, useCtx, type ScreenCtx, type ScreenEngine } from '../ctx';
import { downloadBlob, reportName } from '../download';
import { dayMonth, fmtDate, monthYear } from '../format';
import { useBreakpoint, useScope } from '../hooks';
import { Icon } from '../icons';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Empty } from '../kit/Empty';
import { Segmented } from '../kit/Segmented';
import { StatCard } from '../kit/StatCard';
import { Table, type Column } from '../kit/Table';
import { go, useRoute } from '../router';
import { useApp } from '../store';

// ---------- URL state: ?range=week|month|period|year|custom&from=&to=&cur= ----------

export interface ReportQuery { kind: RangeKind; from?: string; to?: string; cur?: string; /** presets: steps back from the current range (integer <= 0, absent = 0) */ o?: number }

export function reportQs(q: ReportQuery): string {
  const s = new URLSearchParams();
  s.set('range', q.kind);
  if (q.kind === 'custom') {
    s.set('from', q.from ?? '');
    s.set('to', q.to ?? '');
  }
  if (q.cur) s.set('cur', q.cur);
  if (q.kind !== 'custom' && q.o && q.o < 0) s.set('o', String(q.o));
  return s.toString();
}

// ---------- the report model, shared by the screen and the print view ----------

const ZERO: ScopeTotals = { income: 0, expense: 0, savings: 0, transferIn: 0, transferOut: 0, byCategoryName: {}, byMember: {} };

export interface SpaceRow { id: ID; name: string; income: Minor; expense: Minor; savings: Minor }

export interface ReportModel {
  sp: Spaces;
  single: boolean;
  scopeName: string;
  kind: RangeKind;
  /** steps back from the current range (0 = current; presets only) */
  offset: number;
  /** the URL asked for a custom range that is not valid (the month is shown instead) */
  customError: CustomError | null;
  range: DateRange;
  prev: DateRange;
  rangeLabel: string;
  prevLabel: string;
  /** label of the range after the selected one (presets, offset < 0) */
  nextLabel: string;
  /** the selected preset range is the earliest one (the previous would start before 2000-01-01) */
  atFirst: boolean;
  currencies: Currency[];
  cur: Currency;
  /** the currency came from the URL (kept in links) */
  curPicked: boolean;
  tot: ScopeTotals;
  prevTot: ScopeTotals;
  bucket: Bucket;
  bars: BarPair[];
  year: number;
  cats: CategoryRow[];
  members: ReturnType<typeof memberRows>;
  spaces: SpaceRow[] | null;
}

const spanLabel = (r: DateRange) => {
  const y = (d: string) => fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' });
  if (r.from === r.to) return y(r.from);
  return `${r.from.slice(0, 4) === r.to.slice(0, 4) ? dayMonth(r.from) : y(r.from)} – ${y(r.to)}`;
};

function labelOf(kind: RangeKind, r: DateRange): string {
  if (kind === 'month') return monthYear(r.from);
  if (kind === 'year') return r.from.slice(0, 4);
  if (kind === 'period') return t('dash.payPeriod', { range: `${dayMonth(r.from)} – ${dayMonth(r.to)}` });
  return spanLabel(r);
}

export function buildReport(engine: ScreenEngine, spaceIds: ID[], q: Record<string, string>, today: string): ReportModel {
  const sp: Spaces = spaceIds.map((id) => ({ id, state: engine.state(id) }));
  const single = sp.length === 1;
  const startDay = single ? (sp[0].state.meta?.periodStartDay ?? 1) : 1;
  // no range in the URL: a single space whose pay period starts after the 1st opens on that period, otherwise the month
  const fallback: RangeKind = single && startDay > 1 ? 'period' : 'month';
  let kind: RangeKind = (RANGE_KINDS as string[]).includes(q.range) ? (q.range as RangeKind) : fallback;
  if (kind === 'period' && !single) kind = 'month';
  const customError = kind === 'custom' ? checkCustom(q.from, q.to) : null;
  const shift = kind === 'custom' ? null : shiftedRange(kind, today, startDay, parseOffset(q.o));
  const offset = shift?.offset ?? 0;
  const range: DateRange = shift ? shift.range : customError ? presetRange('month', today) : { from: q.from, to: q.to };
  const prev = previousRange(kind === 'custom' && customError ? 'month' : kind, range, startDay);

  const bal = scopeBalances(sp, today);
  const currencies = Object.keys(bal);
  const curPicked = !!q.cur && currencies.includes(q.cur);
  const cur = curPicked ? q.cur : (primaryCurrency(bal) ?? 'EUR');
  const tot = scopeTotals(sp, range.from, range.to)[cur] ?? ZERO;
  const prevTot = scopeTotals(sp, prev.from, prev.to)[cur] ?? ZERO;

  const bucket = bucketFor(range);
  const years = range.from.slice(0, 4) !== range.to.slice(0, 4);
  const bars: BarPair[] = series(sp, range.from, range.to, bucket, cur).map((r) => ({
    label: bucket === 'day' ? String(Number(r.label)) : bucket === 'week' ? r.label : fmtDate(`${r.key}-01`, years ? { month: 'short', year: '2-digit' } : { month: 'short' }),
    income: r.income,
    expense: r.expense,
  }));

  let spaces: SpaceRow[] | null = null;
  if (!single && sp.length > 1) {
    spaces = [];
    for (const s of sp) {
      const x = scopeTotals([s], range.from, range.to)[cur];
      if (!x || (!(s.state.meta?.currencies ?? []).includes(cur) && x.income === 0 && x.expense === 0)) continue;
      spaces.push({ id: s.id, name: spaceName(s.state, s.id), income: x.income, expense: x.expense, savings: x.savings });
    }
  }

  return {
    sp,
    single,
    scopeName: single ? spaceName(sp[0].state, sp[0].id) : t('dash.allSpaces'),
    kind,
    offset,
    customError,
    range,
    prev,
    rangeLabel: labelOf(kind === 'custom' && customError ? 'month' : kind, range),
    prevLabel: labelOf(kind === 'custom' && customError ? 'month' : kind, prev),
    atFirst: kind !== 'custom' && offset <= minOffset(kind, today, startDay),
    nextLabel: shift && offset < 0 ? labelOf(kind as Exclude<RangeKind, 'custom'>, shiftedRange(kind as Exclude<RangeKind, 'custom'>, today, startDay, offset + 1).range) : '',
    currencies,
    cur,
    curPicked,
    tot,
    prevTot,
    bucket,
    bars,
    year: Number(range.to.slice(0, 4)),
    cats: categoryRows(sp, range, prev, cur),
    members: memberRows(sp, range, cur),
    spaces,
  };
}

/** The report for the current route and scope (null before the session is there). */
export function useReport(p: ScreenCtx) {
  const ctx = useCtx(p);
  const route = useRoute();
  const { spaceIds } = useScope(p.session);
  if (!ctx) return null;
  return { ctx, query: route.query, model: buildReport(ctx.engine, spaceIds, route.query, todayISO()) };
}

// ---------- pieces shared by the screen and the print view ----------

const pct = (v: number, f: NumberFormat) => `${v.toFixed(1).replace('.', f.decimal)}%`;
const signedPct = (d: number) => `${d > 0 ? '+' : ''}${d}%`;

function Delta(p: { delta: number | null; amount: Minor; /** for expenses a rise is bad */ costs?: boolean }) {
  if (p.delta === null) return <span class="rep-delta">{p.amount > 0 ? t('rep.cat.new') : '—'}</span>;
  const tone = p.delta === 0 ? '' : (p.delta > 0) === !!p.costs ? ' bad' : ' good';
  return <span class={`rep-delta${tone}`}>{signedPct(p.delta)}</span>;
}

export function Stats(p: { m: ReportModel; fmt: (v: Minor) => string }) {
  const { tot, prevTot } = p.m;
  const hint = (cur: Minor, prev: Minor, fallback: MsgKey) => {
    const d = deltaPct(cur, prev);
    return d === null ? t(fallback) : t('rep.vsPrev', { pct: signedPct(d) });
  };
  return (
    <div class="dash-stats rep-stats" data-testid="rep-stats">
      <div data-testid="stat-income">
        <StatCard label={t('rep.stat.income')} value={p.fmt(tot.income)} hint={hint(tot.income, prevTot.income, 'rep.hint.range')} tone="green" icon="income" />
      </div>
      <div data-testid="stat-expense">
        <StatCard label={t('rep.stat.expense')} value={p.fmt(tot.expense)} hint={hint(tot.expense, prevTot.expense, 'rep.hint.range')} tone="coral" icon="expense" />
      </div>
      <div data-testid="stat-savings">
        <StatCard label={t('rep.stat.savings')} value={p.fmt(tot.savings)} hint={t('rep.hint.savings')} tone="blue" icon="wallet" />
      </div>
      <div data-testid="stat-transferIn">
        <StatCard label={t('rep.stat.transferIn')} value={p.fmt(tot.transferIn)} hint={t('rep.hint.transfers')} tone="purple" icon="transfer" />
      </div>
      <div data-testid="stat-transferOut">
        <StatCard label={t('rep.stat.transferOut')} value={p.fmt(tot.transferOut)} hint={t('rep.hint.transfers')} tone="purple" icon="transfer" />
      </div>
    </div>
  );
}

/** Year-over-year points; months of the report year that are still to come have no value. */
export function yoyData(m: ReportModel, metric: 'income' | 'expense', today = todayISO()): LinePoint[] {
  const now = today.slice(0, 7);
  return yearOverYear(m.sp, m.year, m.cur, metric).map((x) => ({
    label: fmtDate(`${m.year}-${String(x.month).padStart(2, '0')}-01`, { month: 'short' }),
    a: `${m.year}-${String(x.month).padStart(2, '0')}` > now ? null : x.current,
    b: x.previous,
  }));
}

/** A table: the kit table on screen (rows become cards on narrow screens), a plain one in the print view. */
export function RepTable(p: { columns: Column[]; rows: Record<string, ComponentChildren>[]; empty: string; plain?: boolean }) {
  if (!p.plain) return <Table columns={p.columns} rows={p.rows} empty={p.empty} class="rep-table" />;
  if (p.rows.length === 0) return <p class="k-table-empty">{p.empty}</p>;
  return (
    <table class="rp-table">
      <thead>
        <tr>
          {p.columns.map((c) => (
            <th key={c.key} scope="col" class={c.align === 'right' ? 'r' : undefined}>{c.header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {p.rows.map((r, i) => (
          <tr key={i}>
            {p.columns.map((c) => (
              <td key={c.key} class={c.align === 'right' ? 'r' : undefined}>{r[c.key]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function CategoryTable(p: { m: ReportModel; fmt: (v: Minor) => string; nf: NumberFormat; plain?: boolean }) {
  const name = (n: string) => (n === 'uncategorized' ? t('tx.uncategorized') : n);
  return (
    <RepTable
      plain={p.plain}
      empty={t('rep.cat.empty')}
      columns={[
        { key: 'name', header: t('rep.col.category') },
        { key: 'amount', header: t('rep.col.amount'), align: 'right' },
        { key: 'share', header: t('rep.col.share'), align: 'right' },
        { key: 'delta', header: t('rep.col.change'), align: 'right' },
      ]}
      rows={p.m.cats.map((c) => ({ name: name(c.name), amount: p.fmt(c.amount), share: pct(c.share, p.nf), delta: <Delta delta={c.delta} amount={c.amount} costs /> }))}
    />
  );
}

export function MemberTable(p: { m: ReportModel; fmt: (v: Minor) => string; nf: NumberFormat; plain?: boolean }) {
  const { rows, others } = p.m.members;
  const total = p.m.tot.expense;
  const share = (v: Minor) => pct(total > 0 ? Math.round((v / total) * 1000) / 10 : 0, p.nf);
  const out = rows.map((r) => ({ name: r.name, income: p.fmt(r.income), expense: p.fmt(r.expense), share: share(r.expense) }));
  if (others) out.push({ name: t('rep.member.others'), income: p.fmt(others.income), expense: p.fmt(others.expense), share: share(others.expense) });
  return (
    <RepTable
      plain={p.plain}
      empty={t('rep.member.empty')}
      columns={[
        { key: 'name', header: t('rep.col.member') },
        { key: 'income', header: t('rep.col.income'), align: 'right' },
        { key: 'expense', header: t('rep.col.expense'), align: 'right' },
        { key: 'share', header: t('rep.col.shareExp'), align: 'right' },
      ]}
      rows={out}
    />
  );
}

export function SpaceTable(p: { rows: SpaceRow[]; fmt: (v: Minor) => string; plain?: boolean }) {
  return (
    <RepTable
      plain={p.plain}
      empty={t('rep.cat.empty')}
      columns={[
        { key: 'name', header: t('rep.col.space') },
        { key: 'income', header: t('rep.col.income'), align: 'right' },
        { key: 'expense', header: t('rep.col.expense'), align: 'right' },
        { key: 'savings', header: t('rep.col.savings'), align: 'right' },
      ]}
      rows={p.rows.map((r) => ({ name: r.name, income: p.fmt(r.income), expense: p.fmt(r.expense), savings: p.fmt(r.savings) }))}
    />
  );
}

export const donutSlices = (m: ReportModel) =>
  m.cats.filter((c) => c.amount > 0).map((c) => ({ label: c.name === 'uncategorized' ? t('tx.uncategorized') : c.name, value: c.amount }));

export const chartSub = (b: Bucket) => t(b === 'day' ? 'rep.chart.day' : b === 'week' ? 'rep.chart.week' : 'rep.chart.month');

/** Summary columns of the Excel file: the whole range up to a month, otherwise one column per month. */
function excelPeriods(r: DateRange): Period[] {
  if (rangeDays(r) <= 31) return [{ key: `${r.from} – ${r.to}`, start: r.from, end: r.to }];
  return monthSlices(r);
}

// ---------- the screen ----------

export function Reports(p: ScreenCtx) {
  const app = useApp();
  const rep = useReport(p);
  const bp = useBreakpoint();
  const [metric, setMetric] = useState<'expense' | 'income'>('expense');
  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inflight = useRef(false);
  const qFrom = rep?.query.from;
  const qTo = rep?.query.to;
  useEffect(() => setDraft(null), [qFrom, qTo]); // the URL wins once it changes
  if (!rep) return null;
  const { ctx, model: m } = rep;
  const nf = ctx.numberFormat;
  const fmt = (v: Minor) => formatAmount(v, m.cur, nf);
  const trusted = app.settings.mode === 'trusted';

  const base: ReportQuery = { kind: m.kind, from: m.range.from, to: m.range.to, cur: m.curPicked ? m.cur : undefined, o: m.offset };
  const qs = reportQs(base);
  const setKind = (kind: RangeKind) => go('/reports?' + reportQs({ ...base, kind, o: 0 }));
  const setCur = (cur: Currency) => go('/reports?' + reportQs({ ...base, cur }));

  const shown = draft ?? { from: m.kind === 'custom' ? (rep.query.from ?? '') : m.range.from, to: m.kind === 'custom' ? (rep.query.to ?? '') : m.range.to };
  const draftError = draft ? checkCustom(draft.from, draft.to) : m.customError;
  const editDate = (k: 'from' | 'to', v: string) => {
    const next = { ...shown, [k]: v };
    setDraft(next);
    if (!checkCustom(next.from, next.to)) go('/reports?' + reportQs({ ...base, kind: 'custom', from: next.from, to: next.to }));
  };

  const doExport = async () => {
    if (inflight.current) return;
    inflight.current = true;
    setConfirm(false);
    setBusy(true);
    setFailed(false);
    try {
      const blob = await exportExcelSpaces(m.sp.map((s) => ({ name: spaceName(s.state, s.id), state: s.state })), excelPeriods(m.range), m.range, app.settings.lang);
      downloadBlob(blob, reportName(m.range.from, m.range.to));
    } catch {
      setFailed(true);
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };
  // a shared computer keeps a readable file after the app is locked: a second tap first
  const askExport = () => (trusted ? void doExport() : setConfirm(true));

  const preset = m.kind !== 'custom';
  const goOffset = (o: number) => go('/reports?' + reportQs({ ...base, o }));
  const kinds = RANGE_KINDS.filter((k) => k !== 'period' || m.single);
  const yoy = yoyData(m, metric);
  const yoyEmpty = yoy.every((x) => !x.a && x.b === 0);
  const metricName = t(metric === 'expense' ? 'rep.yoy.expense' : 'rep.yoy.income');

  return (
    <div class="dash rep">
      <div class="dash-head rep-head">
        <div class="dash-head-text">
          <h2 class="dash-title">{m.scopeName}</h2>
          {preset ? (
            <div class="txp-nav rep-nav">
              <button type="button" class="k-icon-btn" data-testid="rep-prev" aria-label={`${t('rep.prev')}: ${m.prevLabel}`} disabled={m.atFirst} onClick={() => goOffset(m.offset - 1)}>
                <Icon name="chevronLeft" />
              </button>
              <span class="txp-nav-label" data-testid="rep-range">
                {m.rangeLabel}
              </span>
              <button type="button" class="k-icon-btn" data-testid="rep-next" aria-label={m.nextLabel ? `${t('rep.next')}: ${m.nextLabel}` : t('rep.next')} disabled={m.offset >= 0} onClick={() => goOffset(m.offset + 1)}>
                <Icon name="chevronRight" />
              </button>
            </div>
          ) : (
            <p class="dash-period" data-testid="rep-range">
              <Icon name="calendar" size={16} />
              {m.rangeLabel}
            </p>
          )}
        </div>
        <div class="dash-head-actions rep-head-actions">
          <Button variant="outline" disabled={busy} onClick={askExport}>
            <Icon name="download" size={18} />
            {t('rep.export')}
          </Button>
          <a class="k-btn primary" href={`#/reports/print?${qs}`}>
            <Icon name="print" size={18} />
            {t('rep.print')}
          </a>
        </div>
      </div>

      {confirm ? (
        <div class="note rep-confirm" role="alertdialog" aria-label={t('settings.downloadWarnTitle')}>
          <p>{t('settings.downloadWarn')}</p>
          <div class="row">
            <Button disabled={busy} onClick={() => void doExport()}>{t('settings.downloadAnyway')}</Button>
            <Button variant="outline" onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
          </div>
        </div>
      ) : null}
      {failed ? <p class="error" role="alert">{t('rep.exportFailed')}</p> : null}

      <div class="rep-bar">
        <Segmented
          label={t('rep.range')}
          value={m.kind}
          onChange={setKind}
          class="rep-ranges"
          options={kinds.map((k) => ({ value: k, label: t(`rep.range.${k}` as const) }))}
        />
        {m.kind === 'custom' ? (
          <div class="rep-custom">
            <label class="rep-date">
              <span>{t('rep.from')}</span>
              <input type="date" value={shown.from} max={shown.to || undefined} aria-invalid={!!draftError} onChange={(e) => editDate('from', e.currentTarget.value)} />
            </label>
            <label class="rep-date">
              <span>{t('rep.to')}</span>
              <input type="date" value={shown.to} min={shown.from || undefined} aria-invalid={!!draftError} onChange={(e) => editDate('to', e.currentTarget.value)} />
            </label>
          </div>
        ) : null}
        {m.currencies.length > 1 ? (
          <Segmented label={t('dash.currencyPick')} value={m.cur} onChange={setCur} class="rep-cur" options={m.currencies.map((c) => ({ value: c, label: c }))} />
        ) : null}
      </div>
      {m.kind === 'custom' && draftError ? (
        <p class="error rep-err" role="alert">{t(`rep.err.${draftError}` as const)}</p>
      ) : null}

      <Stats m={m} fmt={fmt} />

      <div class="dash-row rep-row">
        <Card title={t('rep.chart.title')} subtitle={`${chartSub(m.bucket)} · ${m.rangeLabel}`} class="rep-bars" testId="rep-bars">
          <BarPairs data={m.bars} currency={m.cur} format={nf} height={bp === 'phone' ? 200 : 240} />
        </Card>
        <Card
          title={t('rep.yoy.title')}
          subtitle={t('rep.yoy.sub', { year: m.year, prev: m.year - 1 })}
          class="rep-yoy"
          testId="rep-yoy"
          action={
            <Segmented
              label={t('rep.yoy.metric')}
              value={metric}
              onChange={setMetric}
              options={[
                { value: 'expense', label: t('rep.yoy.expense') },
                { value: 'income', label: t('rep.yoy.income') },
              ]}
            />
          }
        >
          {yoyEmpty ? (
            <Empty icon="reports" text={t('chart.empty')} />
          ) : (
            <LineCompare data={yoy} names={{ a: String(m.year), b: String(m.year - 1) }} metric={metricName} currency={m.cur} format={nf} height={bp === 'phone' ? 200 : 240} />
          )}
        </Card>
      </div>

      <div class="dash-row rep-row rep-row-cats">
        <Card title={t('rep.cat.title')} subtitle={t('rep.cat.sub', { range: m.prevLabel })} class="rep-cats" testId="rep-cats">
          <CategoryTable m={m} fmt={fmt} nf={nf} />
        </Card>
        <Card title={t('rep.donut.title')} subtitle={m.rangeLabel} class="rep-donut" testId="rep-donut">
          <Donut slices={donutSlices(m)} centerLabel={t('dash.breakdownCenter')} centerValue={fmt(m.tot.expense)} currency={m.cur} format={nf} />
        </Card>
      </div>

      <div class={`dash-row rep-row${m.spaces ? '' : ' one'}`}>
        <Card title={t('rep.member.title')} subtitle={m.rangeLabel} class="rep-members" testId="rep-members">
          <MemberTable m={m} fmt={fmt} nf={nf} />
        </Card>
        {m.spaces ? (
          <Card title={t('rep.space.title')} subtitle={m.rangeLabel} class="rep-spaces" testId="rep-spaces">
            <SpaceTable rows={m.spaces} fmt={fmt} />
          </Card>
        ) : null}
      </div>
    </div>
  );
}
