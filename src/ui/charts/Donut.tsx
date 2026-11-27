import { formatAmount, DEFAULT_FORMAT, type NumberFormat } from '../../core/money';
import { t } from '../../i18n';
import { Empty } from '../kit/Empty';

export interface DonutSlice { label: string; value: number; color?: string }

const PALETTE = ['var(--blue)', 'var(--green)', 'var(--purple)', 'var(--gold)', 'var(--coral)', 'var(--muted)'];
const R = 48;
const SW = 18;
const C = 2 * Math.PI * R;
const GAP_DEG = 1.5;

export function Donut(p: { slices: DonutSlice[]; centerLabel: string; centerValue: string; format?: NumberFormat; currency: string }) {
  const clean = p.slices
    .map((s) => ({ ...s, value: Number.isFinite(s.value) && s.value > 0 ? s.value : 0 }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = clean.reduce((s, x) => s + x.value, 0);
  if (total === 0) return <Empty icon="reports" text={t('chart.empty')} />;

  const top = clean.slice(0, 5);
  const rest = clean.slice(5);
  const items = top.map((s, i) => ({ label: s.label, value: s.value, color: s.color ?? PALETTE[i] }));
  if (rest.length) items.push({ label: t('chart.other'), value: rest.reduce((s, x) => s + x.value, 0), color: PALETTE[5] });

  const fmt = (v: number) => formatAmount(v, p.currency, p.format ?? DEFAULT_FORMAT);
  const pct = (v: number) => {
    const r = Math.round((v / total) * 100);
    return r === 0 && v > 0 ? '<1%' : `${r}%`;
  };
  const aria = t('chart.donut.aria', {
    label: p.centerLabel,
    total: p.centerValue,
    items: items.map((s) => `${s.label} ${fmt(s.value)} (${pct(s.value)})`).join(', '),
  });

  let acc = 0;
  const arcs = items.map((s) => {
    const frac = s.value / total;
    const start = acc;
    acc += frac;
    const single = items.length === 1;
    const len = single ? C : Math.max(0, frac * C - (GAP_DEG / 360) * C);
    return { ...s, len, rot: start * 360 - 90 + (single ? 0 : GAP_DEG / 2) };
  });

  return (
    <div class="c-chart c-donut">
      <div class="c-ring">
        <svg viewBox="0 0 120 120" role="img" aria-label={aria}>
          {arcs.map((a, i) => (
            <circle
              key={i}
              class="c-arc"
              cx="60" cy="60" r={R}
              fill="none"
              stroke={a.color}
              stroke-width={SW}
              stroke-dasharray={`${a.len} ${Math.max(0, C - a.len)}`}
              transform={`rotate(${a.rot} 60 60)`}
            >
              <title>{`${a.label} · ${fmt(a.value)} (${pct(a.value)})`}</title>
            </circle>
          ))}
        </svg>
        <div class="c-center" aria-hidden="true">
          <small>{p.centerLabel}</small>
          <strong>{p.centerValue}</strong>
        </div>
      </div>
      <ul class="c-legend">
        {items.map((s, i) => (
          <li key={i}>
            <span class="dot" style={{ background: s.color }} />
            <span class="nm">{s.label}</span>
            <span class="vl">{fmt(s.value)}</span>
            <span class="pc">{pct(s.value)}</span>
          </li>
        ))}
      </ul>
      <table class="sr-only">
        <caption>{t('chart.caption.donut')}</caption>
        <thead>
          <tr><th scope="col">{t('chart.col.item')}</th><th scope="col">{t('chart.col.amount')}</th><th scope="col">{t('chart.col.share')}</th></tr>
        </thead>
        <tbody>
          {items.map((s, i) => (
            <tr key={i}><th scope="row">{s.label}</th><td>{fmt(s.value)}</td><td>{pct(s.value)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
