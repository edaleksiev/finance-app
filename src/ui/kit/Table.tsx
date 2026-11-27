import type { ComponentChildren } from 'preact';

export interface Column {
  key: string;
  header: string;
  align?: 'left' | 'right';
  /** extra class on the column's cells (header and body) */
  class?: string;
}

export interface RowProps {
  key?: string;
  testId?: string;
  class?: string;
}

/** `rowHeader`: the first column is the row's header (`th scope="row"`), e.g. the category name of a history row. */
export function Table(p: { columns: Column[]; rows: Record<string, ComponentChildren>[]; empty: string; rowProps?: (i: number) => RowProps; rowHeader?: boolean; class?: string }) {
  if (p.rows.length === 0) return <p class="k-table-empty">{p.empty}</p>;
  const cls = (c: Column) => [c.align === 'right' ? 'r' : '', c.class ?? ''].filter(Boolean).join(' ') || undefined;
  return (
    <div class={`k-table-wrap${p.class ? ' ' + p.class : ''}`}>
      <table class="k-table">
        <thead>
          <tr>
            {p.columns.map((c) => (
              <th key={c.key} class={cls(c)} scope="col">{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {p.rows.map((r, i) => {
            const rp = p.rowProps?.(i) ?? {};
            return (
              <tr key={rp.key ?? i} class={rp.class} data-testid={rp.testId}>
                {p.columns.map((c, ci) =>
                  p.rowHeader && ci === 0 ? (
                    <th key={c.key} class={cls(c)} scope="row" data-label={c.header}>{r[c.key]}</th>
                  ) : (
                    <td key={c.key} class={cls(c)} data-label={c.header}>{r[c.key]}</td>
                  ),
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
