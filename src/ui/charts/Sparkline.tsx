export function Sparkline(p: { values: number[]; tone?: 'green' | 'coral' | 'blue' }) {
  const W = 80, H = 24, pad = 2;
  const v = p.values.map((n) => (Number.isFinite(n) ? n : 0));
  const min = Math.min(...v, 0);
  const max = Math.max(...v, 0);
  const span = max - min || 1;
  const pts = v.map((n, i) => {
    const x = v.length === 1 ? W / 2 : pad + (i * (W - 2 * pad)) / (v.length - 1);
    const y = H - pad - ((n - min) / span) * (H - 2 * pad);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const color = `var(--${p.tone ?? 'blue'})`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" focusable="false">
      {pts.length > 1 ? (
        <polyline points={pts.join(' ')} fill="none" stroke={color} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
      ) : pts.length === 1 ? (
        <circle cx={pts[0].split(',')[0]} cy={pts[0].split(',')[1]} r="1.5" fill={color} />
      ) : null}
    </svg>
  );
}
