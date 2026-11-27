import type { ComponentChildren } from 'preact';

export function Card(p: { title?: string; subtitle?: string; action?: ComponentChildren; hero?: boolean; class?: string; testId?: string; children?: ComponentChildren }) {
  return (
    <section class={`k-card${p.hero ? ' hero' : ''}${p.class ? ' ' + p.class : ''}`} data-testid={p.testId}>
      {p.title || p.action ? (
        <header class="k-card-head">
          <div>
            {p.title ? <h2 class="k-card-title">{p.title}</h2> : null}
            {p.subtitle ? <p class="k-card-sub">{p.subtitle}</p> : null}
          </div>
          {p.action ? <div class="k-card-action">{p.action}</div> : null}
        </header>
      ) : null}
      {p.children}
    </section>
  );
}
