import { useEffect, useRef } from 'preact/hooks';
import { formatAmount, type Minor } from '../../core/money';
import { todayISO } from '../../core/period';
import { t } from '../../i18n';
import { BarPairs } from '../charts/BarPairs';
import { Donut } from '../charts/Donut';
import { LineCompare } from '../charts/LineCompare';
import type { ScreenCtx } from '../ctx';
import { fmtDate } from '../format';
import { Icon } from '../icons';
import { CategoryTable, MemberTable, SpaceTable, Stats, chartSub, donutSlices, reportQs, useReport, yoyData } from './Reports';

/** Delay before the print dialog, so the charts have measured their width. */
const PRINT_DELAY_MS = 300;

/**
 * `#/reports/print?…`: the report as a clean A4 page without the app frame. Opens the print dialog once after
 * the first render (the browser's "Save as PDF" makes the file); "Back" and "Print" are not printed.
 */
export function ReportPrint(p: ScreenCtx) {
  const rep = useReport(p);
  const ready = !!rep;
  const printed = useRef(false); // at most one automatic print per mount, whatever re-renders
  useEffect(() => {
    if (!ready || printed.current) return;
    const id = setTimeout(() => {
      if (printed.current) return;
      printed.current = true;
      window.print();
    }, PRINT_DELAY_MS);
    return () => clearTimeout(id);
  }, [ready]);
  if (!rep) return null;
  const { ctx, model: m } = rep;
  const nf = ctx.numberFormat;
  const fmt = (v: Minor) => formatAmount(v, m.cur, nf);
  const back = `#/reports?${reportQs({ kind: m.kind, from: m.range.from, to: m.range.to, cur: m.curPicked ? m.cur : undefined, o: m.offset })}`;
  const yoyE = yoyData(m, 'expense');
  const yoyI = yoyData(m, 'income');
  const names = { a: String(m.year), b: String(m.year - 1) };
  const today = todayISO();

  return (
    <div class="rp">
      <div class="rp-tools no-print">
        <a class="k-btn outline" href={back}>
          <Icon name="chevronLeft" size={18} />
          {t('rep.print.back')}
        </a>
        <button type="button" class="k-btn primary" onClick={() => window.print()}>
          <Icon name="print" size={18} />
          {t('rep.print')}
        </button>
      </div>
      <article class="rp-sheet">
        <header class="rp-head">
          <h1>{t('rep.print.title')}</h1>
          <p class="rp-scope">{m.scopeName}</p>
          <dl class="rp-meta">
            <div><dt>{t('rep.print.range')}</dt><dd data-testid="rep-range">{m.rangeLabel}</dd></div>
            <div><dt>{t('rep.print.compare')}</dt><dd>{m.prevLabel}</dd></div>
            <div><dt>{t('rep.print.currency')}</dt><dd>{m.cur}</dd></div>
            <div><dt>{t('rep.print.generated')}</dt><dd>{fmtDate(today, { day: 'numeric', month: 'long', year: 'numeric' })}</dd></div>
          </dl>
        </header>

        <Stats m={m} fmt={fmt} />

        <section class="rp-sec">
          <h2>{t('rep.chart.title')} <small>{chartSub(m.bucket)}</small></h2>
          <BarPairs data={m.bars} currency={m.cur} format={nf} height={200} />
        </section>

        <section class="rp-sec">
          <h2>{t('rep.yoy.title')} <small>{t('rep.yoy.sub', { year: m.year, prev: m.year - 1 })}</small></h2>
          <div class="rp-two">
            <div>
              <h3>{t('rep.yoy.expense')}</h3>
              <LineCompare data={yoyE} names={names} metric={t('rep.yoy.expense')} currency={m.cur} format={nf} height={170} />
            </div>
            <div>
              <h3>{t('rep.yoy.income')}</h3>
              <LineCompare data={yoyI} names={names} metric={t('rep.yoy.income')} currency={m.cur} format={nf} height={170} />
            </div>
          </div>
        </section>

        <section class="rp-sec rp-cats">
          <h2>{t('rep.cat.title')} <small>{t('rep.cat.sub', { range: m.prevLabel })}</small></h2>
          <div class="rp-cat-body">
            <div class="rp-donut">
              <Donut slices={donutSlices(m)} centerLabel={t('dash.breakdownCenter')} centerValue={fmt(m.tot.expense)} currency={m.cur} format={nf} />
            </div>
            <CategoryTable m={m} fmt={fmt} nf={nf} plain />
          </div>
        </section>

        <section class="rp-sec">
          <h2>{t('rep.member.title')}</h2>
          <MemberTable m={m} fmt={fmt} nf={nf} plain />
        </section>

        {m.spaces ? (
          <section class="rp-sec">
            <h2>{t('rep.space.title')}</h2>
            <SpaceTable rows={m.spaces} fmt={fmt} plain />
          </section>
        ) : null}
      </article>
    </div>
  );
}
