import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAmount, type NumberFormat } from '../../core/money';
import { getLang, t } from '../../i18n';
import { niceMax } from './BarPairs';

/** `a: null` = no value yet (a month still to come): the line stops there. */
export interface LinePoint { label: string; a: number | null; b: number }

const clean = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

function compact(v: number, currency: string): string {
  try {
    return new Intl.NumberFormat(getLang(), { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(v / 100);
  } catch {
    return String(Math.round(v / 100));
  }
}

/**
 * Two series on one axis (e.g. this year and the year before, by month): series A a solid blue line, series B a
 * dashed gold line, so the two differ by more than colour. A hidden table carries the numbers for screen readers.
 */
export function LineCompare(p: {
  data: LinePoint[];
  names: { a: string; b: string };
  /** what the values are, for the accessible name ("Expenses") */
  metric: string;
  currency: string;
  format: NumberFormat;
  height?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setW(w);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = p.data.map((d) => ({ label: d.label, a: d.a === null ? null : clean(d.a), b: clean(d.b) }));
  const fmt = (v: number) => formatAmount(v, p.currency, p.format);
  const max = Math.max(0, ...data.flatMap((d) => [d.a ?? 0, d.b]));
  const H = p.height ?? 220;
  const narrow = W < 480;
  const top = niceMax(max);
  const yFmt = (v: number) => (narrow ? compact(v, p.currency) : fmt(v));
  const fr = [0, 0.25, 0.5, 0.75, 1];
  const ticks = fr.map((f) => Math.round(top * f));
  const longest = Math.max(...ticks.map((v) => yFmt(v).length));
  const padL = Math.ceil(longest * 6.4) + 12, padR = 12, padT = 10, padB = 24;
  const iw = Math.max(1, W - padL - padR);
  const ih = H - padT - padB;
  const n = Math.max(1, data.length);
  const x = (i: number) => padL + (n === 1 ? iw / 2 : (iw * i) / (n - 1));
  const y = (v: number) => padT + ih - (v / top) * ih;
  const path = (k: 'a' | 'b') => {
    let out = '';
    let pen = false;
    data.forEach((d, i) => {
      const v = d[k];
      if (v === null) return void (pen = false);
      out += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return out;
  };
  const step = Math.ceil(n / Math.max(1, Math.min(12, Math.floor(iw / 40))));
  const sumA = data.reduce((s, d) => s + (d.a ?? 0), 0);
  const sumB = data.reduce((s, d) => s + d.b, 0);
  const aria = t('chart.yoy.aria', { metric: p.metric, year: p.names.a, a: fmt(sumA), prev: p.names.b, b: fmt(sumB) });

  return (
    <div class="c-chart c-line" ref={box}>
      <ul class="c-legend-inline">
        <li><span class="c-swatch a" aria-hidden="true" />{p.names.a}</li>
        <li><span class="c-swatch b" aria-hidden="true" />{p.names.b}</li>
      </ul>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} preserveAspectRatio="xMidYMid meet">
        {fr.map((f, k) => (
          <g key={f}>
            <line class="c-grid" x1={padL} x2={W - padR} y1={y(top * f)} y2={y(top * f)} />
            <text class="c-axis" x={padL - 6} y={y(top * f) + 3} text-anchor="end">{yFmt(ticks[k])}</text>
          </g>
        ))}
        <path class="c-ln b" d={path('b')} fill="none" />
        <path class="c-ln a" d={path('a')} fill="none" />
        {data.map((d, i) => (
          <g key={i}>
            <circle class="c-pt b" cx={x(i)} cy={y(d.b)} r={3.5}>
              <title>{`${d.label} ${p.names.b} · ${fmt(d.b)}`}</title>
            </circle>
            {d.a !== null && (
              <circle class="c-pt a" cx={x(i)} cy={y(d.a)} r={4}>
                <title>{`${d.label} ${p.names.a} · ${fmt(d.a)}`}</title>
              </circle>
            )}
            {i % step === 0 && <text class="c-axis c-xl" x={x(i)} y={H - 6} text-anchor="middle">{d.label}</text>}
          </g>
        ))}
      </svg>
      <table class="sr-only">
        <caption>{t('chart.caption.yoy')}</caption>
        <thead>
          <tr><th scope="col">{t('chart.col.month')}</th><th scope="col">{p.names.a}</th><th scope="col">{p.names.b}</th></tr>
        </thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={i}><th scope="row">{d.label}</th><td>{d.a === null ? '—' : fmt(d.a)}</td><td>{fmt(d.b)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
