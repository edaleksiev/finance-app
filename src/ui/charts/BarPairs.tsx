import { formatAmount, type NumberFormat } from '../../core/money';
import { t } from '../../i18n';
import { Empty } from '../kit/Empty';

export interface BarPair { label: string; income: number; expense: number }

/** Smallest "nice" value (1/2/2.5/5 x 10^n) that is >= max. */
export function niceMax(max: number): number {
  if (!(max > 0) || !Number.isFinite(max)) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= max) return m * pow;
  return 10 * pow;
}

const clamp = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/** Bar with rounded top corners only. */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function BarPairs(p: { data: BarPair[]; currency: string; format: NumberFormat; height?: number }) {
  const data = p.data.map((d) => ({ label: d.label, income: clamp(d.income), expense: clamp(d.expense) }));
  const max = Math.max(0, ...data.flatMap((d) => [d.income, d.expense]));
  if (data.length === 0 || max === 0) return <Empty icon="reports" text={t('chart.empty')} />;

  const fmt = (v: number) => formatAmount(v, p.currency, p.format);
  const H = p.height ?? 220;
  const W = 640;
  const padL = 64, padR = 8, padT = 10, padB = 24;
  const iw = W - padL - padR;
  const ih = H - padT - padB;
  const top = niceMax(max);
  const y = (v: number) => padT + ih - (v / top) * ih;
  const slot = iw / data.length;
  const bw = Math.max(1, Math.min(24, (slot * 0.8) / 2));
  const step = Math.ceil(data.length / 8);
  const totalIn = data.reduce((s, d) => s + d.income, 0);
  const totalEx = data.reduce((s, d) => s + d.expense, 0);
  const aria = t('chart.bars.aria', { income: fmt(totalIn), expense: fmt(totalEx) });

  return (
    <div class="c-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} preserveAspectRatio="xMidYMid meet">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line class="c-grid" x1={padL} x2={W - padR} y1={y(top * f)} y2={y(top * f)} />
            <text class="c-axis" x={padL - 6} y={y(top * f) + 3} text-anchor="end">{fmt(Math.round(top * f))}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx = padL + slot * i + slot / 2;
          const hi = (d.income / top) * ih;
          const he = (d.expense / top) * ih;
          return (
            <g key={i}>
              {d.income > 0 && (
                <path d={barPath(cx - bw, y(d.income), bw - 0.5, hi, 3)} fill="var(--blue)">
                  <title>{`${d.label} · ${t('tx.type.income')} ${fmt(d.income)}`}</title>
                </path>
              )}
              {d.expense > 0 && (
                <path d={barPath(cx + 0.5, y(d.expense), bw - 0.5, he, 3)} fill="var(--coral)">
                  <title>{`${d.label} · ${t('tx.type.expense')} ${fmt(d.expense)}`}</title>
                </path>
              )}
              {i % step === 0 && <text class="c-axis c-xl" x={cx} y={H - 6} text-anchor="middle">{d.label}</text>}
            </g>
          );
        })}
      </svg>
      <table class="sr-only">
        <thead>
          <tr><th>{''}</th><th>{t('tx.type.income')}</th><th>{t('tx.type.expense')}</th></tr>
        </thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={i}><th scope="row">{d.label}</th><td>{fmt(d.income)}</td><td>{fmt(d.expense)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
