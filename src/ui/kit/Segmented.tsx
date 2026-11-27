import { useRef } from 'preact/hooks';

export interface SegOption<T extends string> { value: T; label: string }

/** Segmented control: a radio group of buttons; arrow keys move the choice (roving tab stop). */
export function Segmented<T extends string>(p: { label: string; value: T; options: SegOption<T>[]; onChange: (v: T) => void; class?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const move = (i: number) => {
    const n = p.options.length;
    const next = p.options[(i + n) % n];
    p.onChange(next.value);
    box.current?.querySelectorAll<HTMLButtonElement>('button')[(i + n) % n]?.focus();
  };
  return (
    <div ref={box} class={`k-seg${p.class ? ' ' + p.class : ''}`} role="radiogroup" aria-label={p.label}>
      {p.options.map((o, i) => {
        const on = o.value === p.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            class={on ? 'on' : ''}
            onClick={() => p.onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') (e.preventDefault(), move(i + 1));
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') (e.preventDefault(), move(i - 1));
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
