// Shared period / custom-dates control (Transactions, Dashboard). The selection lives in the URL query:
//   ?p=<n>              period shift from the current one (absent = 0)
//   ?from=<d>&to=<d>    custom dates (either key present = custom mode; '' = open end where allowed)
//   ?date=<d>           a single day (calendar links); same as from=to=<d>
// Changes are written with history.replaceState (no history entry) plus a synthetic hashchange, so every
// useRoute() reader sees them at once; links that change only the hash re-apply on the open page.
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { periodOf, shiftPeriod, todayISO } from '../../core/period';
import { t } from '../../i18n';
import { dayMonth, fmtDate, periodLabel } from '../format';
import { Icon } from '../icons';
import { Button } from '../kit/Button';
import { useRoute } from '../router';

export interface RangeState {
  /** The selected dates, inclusive. '' = open end (only with `openEnds`). */
  range: { start: string; end: string };
  /** The selected range is exactly the current period. */
  isCurrent: boolean;
  /** Custom dates are in use (otherwise a period, `shift` from the current one). */
  custom: boolean;
  shift: number;
  /** Heading label: the period label, or the custom dates. */
  label: string;
  /** Prev/next period buttons with label and "Custom dates", or the from/to inputs and "Use periods". */
  control: JSX.Element;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Usable years: while typing a year, "0002-03-15" is already a real date, which must stay a draft. */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
export const isDate = (s: string) => DATE_RE.test(s) && Number(s.slice(0, 4)) >= MIN_YEAR && Number(s.slice(0, 4)) <= MAX_YEAR && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);

/** A from/to pair that may be applied: dates (or '' when open ends are allowed), from ≤ to. */
function check(from: string, to: string, openEnds: boolean): 'ok' | 'order' | 'incomplete' {
  if ((from && !isDate(from)) || (to && !isDate(to))) return 'incomplete';
  if (!openEnds && (!from || !to)) return 'incomplete';
  if (from && to && from > to) return 'order';
  return 'ok';
}

/** Replaces keys of the current hash query (undefined removes) without a history entry, then notifies routes. */
export function replaceQuery(patch: Record<string, string | undefined>): void {
  const [path, qs = ''] = location.hash.split('?', 2);
  const q = new URLSearchParams(qs);
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) q.delete(k);
    else q.set(k, v);
  }
  const s = q.toString();
  const next = (path || '#/') + (s ? '?' + s : '');
  if (next === location.hash) return;
  history.replaceState(history.state, '', next);
  window.dispatchEvent(new Event('hashchange'));
}

export function useRangeState(opts: { startDay: number; openEnds?: boolean }): RangeState {
  const { startDay } = opts;
  const openEnds = !!opts.openEnds;
  const { query } = useRoute();

  const shift = /^-?\d+$/.test(query.p ?? '') ? Number(query.p) : 0;
  const cur = periodOf(todayISO(), startDay);
  const per = shift === 0 ? cur : shiftPeriod(cur, shift, startDay);

  // the committed custom range from the URL (an invalid one is ignored)
  const hasCustom = 'from' in query || 'to' in query;
  const qFrom = hasCustom ? (query.from ?? '') : (query.date ?? '');
  const qTo = hasCustom ? (query.to ?? '') : (query.date ?? '');
  const custom = (hasCustom || 'date' in query) && check(qFrom, qTo, openEnds) === 'ok';

  // what the inputs show; applied to the URL only when valid
  const [draft, setDraft] = useState({ from: qFrom, to: qTo });
  useEffect(() => setDraft({ from: qFrom, to: qTo }), [qFrom, qTo]);
  const state = check(draft.from, draft.to, openEnds);

  const edit = (from: string, to: string) => {
    setDraft({ from, to });
    if (check(from, to, openEnds) === 'ok') replaceQuery({ from, to, date: undefined });
  };
  const setShift = (n: number) => replaceQuery({ p: n === 0 ? undefined : String(n), from: undefined, to: undefined, date: undefined });

  const range = custom ? { start: qFrom, end: qTo } : { start: per.start, end: per.end };
  const isCurrent = range.start === cur.start && range.end === cur.end;
  const label = custom
    ? qFrom && qTo && qFrom === qTo
      ? fmtDate(qFrom, { day: 'numeric', month: 'long', year: 'numeric' })
      : `${qFrom ? dayMonth(qFrom) : '…'} – ${qTo ? fmtDate(qTo, { day: 'numeric', month: 'short', year: 'numeric' }) : '…'}`
    : periodLabel(per, startDay);

  const control = custom ? (
    <div class="txp-range">
      <label class="txp-date">
        <span>{t('tx.range.from')}</span>
        <input type="date" value={draft.from} aria-invalid={state === 'order'} onInput={(e) => edit(e.currentTarget.value, draft.to)} />
      </label>
      <label class="txp-date">
        <span>{t('tx.range.to')}</span>
        <input type="date" value={draft.to} aria-invalid={state === 'order'} onInput={(e) => edit(draft.from, e.currentTarget.value)} />
      </label>
      <Button variant="outline" class="txp-range-btn" onClick={() => setShift(shift)}>
        {t('tx.range.period')}
      </Button>
      {state === 'order' ? (
        <p class="error txp-range-err" role="alert">
          {t('tx.range.order')}
        </p>
      ) : null}
    </div>
  ) : (
    <div class="txp-period">
      <div class="txp-nav">
        <button type="button" class="k-icon-btn" aria-label={t('tx.prev')} onClick={() => setShift(shift - 1)}>
          <Icon name="chevronLeft" />
        </button>
        <span class="txp-nav-label" data-testid="period">
          {periodLabel(per, startDay)}
        </span>
        <button type="button" class="k-icon-btn" aria-label={t('tx.next')} onClick={() => setShift(shift + 1)}>
          <Icon name="chevronRight" />
        </button>
      </div>
      <Button variant="outline" class="txp-range-btn" onClick={() => edit(per.start, per.end)}>
        <Icon name="calendar" size={18} />
        <span>{t('tx.range.custom')}</span>
      </Button>
    </div>
  );

  return { range, isCurrent, custom, shift, label, control };
}
