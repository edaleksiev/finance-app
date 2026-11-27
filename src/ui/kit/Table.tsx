import type { ComponentChildren } from 'preact';

export interface Column {
  key: string;
  header: string;
  align?: 'left' | 'right';
}

export function Table(p: { columns: Column[]; rows: Record<string, ComponentChildren>[]; empty: string }) {
  if (p.rows.length === 0) return <p class="k-table-empty">{p.empty}</p>;
  return (
    <div class="k-table-wrap">
      <table class="k-table">
        <thead>
          <tr>
            {p.columns.map((c) => (
              <th key={c.key} class={c.align === 'right' ? 'r' : ''} scope="col">{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {p.rows.map((r, i) => (
            <tr key={i}>
              {p.columns.map((c) => (
                <td key={c.key} class={c.align === 'right' ? 'r' : ''} data-label={c.header}>{r[c.key]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
