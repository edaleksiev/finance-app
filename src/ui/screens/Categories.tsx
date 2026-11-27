import { useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount } from '../../core/money';
import { todayISO, periodOf } from '../../core/period';
import { categoryHistory } from '../../domain/categories';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { useCtx, type ScreenCtx } from '../ctx';

const enc = encodeURIComponent;

export function Categories(p: ScreenCtx & { spaceId: ID }) {
  const ctx = useCtx(p);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('');
  const [color, setColor] = useState('#4f46e5');
  const [editing, setEditing] = useState<{ id: ID; name: string } | null>(null);
  const [err, setErr] = useState(false);
  const inflight = useRef(false);
  const state = ctx?.engine.state(p.spaceId);
  if (!ctx || !state) return null;
  const { engine, numberFormat } = ctx;
  const startDay = state.meta?.periodStartDay ?? 1;
  const currencies = state.meta?.currencies ?? [];
  const cur = periodOf(todayISO(), startDay);
  const cats = Object.values(state.category).sort((a, b) => (a.archived ? 1 : 0) - (b.archived ? 1 : 0) || a.name.localeCompare(b.name));
  const hist = currencies.map((c) => ({ currency: c, rows: categoryHistory(state, cur, 6, startDay, c) }));

  const run = async (fn: () => Promise<void>): Promise<void> => {
    if (inflight.current) return;
    inflight.current = true;
    setErr(false);
    try {
      await fn();
    } catch {
      setErr(true);
    } finally {
      inflight.current = false;
    }
  };
  const add = () =>
    run(async () => {
      await engine.record(p.spaceId, { op: 'put', type: 'category', key: newId(), data: { name: name.trim(), icon: icon.trim() || '•', color } });
      setName('');
      setIcon('');
    });
  const rename = () =>
    editing && editing.name.trim()
      ? run(async () => {
          await engine.record(p.spaceId, { op: 'patch', type: 'category', key: editing.id, data: { name: editing.name.trim() } });
          setEditing(null);
        })
      : Promise.resolve();
  const archive = (id: ID) => run(() => engine.record(p.spaceId, { op: 'patch', type: 'category', key: id, data: { archived: true } }).then(() => undefined));

  return (
    <div class="card">
      <h2 class="page-title">{t('cat.title')}</h2>
      <a href={`#/s/${enc(p.spaceId)}`}>{t('cat.back')}</a>

      <div class="field">
        <label>
          <span>{t('cat.name')}</span>
          <input type="text" value={name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
        </label>
      </div>
      <div class="row">
        <div class="field">
          <label>
            <span>{t('cat.icon')}</span>
            <input type="text" value={icon} maxLength={4} autoComplete="off" onInput={(e) => setIcon(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('cat.color')}</span>
            <input type="color" value={color} onInput={(e) => setColor(e.currentTarget.value)} />
          </label>
        </div>
        <button type="button" disabled={!name.trim()} onClick={() => void add()}>
          {t('cat.add')}
        </button>
      </div>
      {err ? (
        <p class="error" role="alert">
          {t('add.saveFailed')}
        </p>
      ) : null}

      <h2>{t('cat.history')}</h2>
      {hist.map(({ currency, rows }) => {
        const first = currency === currencies[0]; // actions only once, in the first table
        return (
        <div class="tablewrap" key={currency}>
          <table class="histtable">
            <caption>{currency}</caption>
            <thead>
              <tr>
                <th scope="col">{t('cat.name')}</th>
                {rows.map((r) => (
                  <th scope="col" key={r.periodKey}>
                    {r.periodKey}
                  </th>
                ))}
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {cats.map((c) => (
                <tr key={c.id} data-testid={first ? `cat-${c.id}` : undefined}>
                  <th scope="row">
                    {first && editing?.id === c.id ? (
                      <input type="text" data-edit aria-label={t('cat.name')} value={editing.name} onInput={(e) => setEditing({ id: c.id, name: e.currentTarget.value })} />
                    ) : (
                      <>
                        <span aria-hidden="true" style={{ color: c.color }}>
                          {c.icon}
                        </span>{' '}
                        {c.name}
                        {c.archived ? ` (${t('cat.archivedTag')})` : ''}
                      </>
                    )}
                  </th>
                  {rows.map((r) => (
                    <td key={r.periodKey}>{r.byCategory[c.id] ? formatAmount(r.byCategory[c.id], currency, numberFormat) : '–'}</td>
                  ))}
                  <td>
                    {c.archived || !first ? null : editing?.id === c.id ? (
                      <>
                        <button type="button" onClick={() => void rename()}>
                          {t('cat.save')}
                        </button>{' '}
                        <button type="button" class="secondary" onClick={() => setEditing(null)}>
                          {t('tx.cancel')}
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" class="secondary" onClick={() => setEditing({ id: c.id, name: c.name })}>
                          {t('cat.rename')}
                        </button>{' '}
                        <button type="button" class="secondary" onClick={() => void archive(c.id)}>
                          {t('cat.archive')}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        );
      })}
    </div>
  );
}
