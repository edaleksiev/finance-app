export interface BarItem {
  id: string;
  label: string;
  value: number;
  color: string;
  /** formatted amount, used for the visible text and the accessible name */
  text: string;
  href?: string;
}

/** Horizontal bars as plain inline SVG; each bar is an image with its totals as accessible name. */
export function Bars({ items }: { items: BarItem[] }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul class="bars">
      {items.map((i) => {
        const w = Math.max(2, Math.round((i.value / max) * 100));
        const inner = (
          <>
            <span class="rowmain">
              <span>{i.label}</span>
              <span>{i.text}</span>
            </span>
            <svg viewBox="0 0 100 6" preserveAspectRatio="none" class="bar" role="img" aria-label={`${i.label}: ${i.text}`}>
              <rect x="0" y="0" width="100" height="6" rx="2" fill="currentColor" opacity="0.12" />
              <rect x="0" y="0" width={w} height="6" rx="2" fill={i.color} />
            </svg>
          </>
        );
        return <li key={i.id}>{i.href ? <a href={i.href}>{inner}</a> : <div class="barrow">{inner}</div>}</li>;
      })}
    </ul>
  );
}
