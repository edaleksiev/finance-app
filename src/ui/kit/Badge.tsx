import type { ComponentChildren } from 'preact';

export function Badge(p: { tone?: 'green' | 'coral' | 'blue' | 'purple' | 'gold' | 'muted'; children?: ComponentChildren }) {
  return <span class={`k-badge tone-${p.tone ?? 'muted'}`}>{p.children}</span>;
}
