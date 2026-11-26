/** Accessible progress bar (value out of max). */
export function Progress(p: { value: number; max: number; label: string }) {
  const max = Math.max(1, p.max);
  const v = Math.min(max, Math.max(0, p.value));
  return (
    <div class="progress" role="progressbar" aria-label={p.label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={v}>
      <div style={{ width: `${Math.round((v / max) * 100)}%` }} />
    </div>
  );
}
