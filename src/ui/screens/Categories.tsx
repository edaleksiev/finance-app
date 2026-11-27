import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount } from '../../core/money';
import { todayISO, periodOf } from '../../core/period';
import { categoryHistory } from '../../domain/categories';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Empty } from '../kit/Empty';
import { Table, type Column } from '../kit/Table';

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

  const live = cats.filter((c) => !c.archived);
  const archived = cats.length - live.length;

  return (
    <div class="dash mg mg-cats">
      <div class="dash-head">
        <div>
          <h2 class="dash-title">{t('cat.title')}</h2>
          <p class="dash-period">{spaceName(state, p.spaceId)}</p>
        </div>
        <div class="dash-head-actions">
          <a class="k-btn outline" href={`#/s/${enc(p.spaceId)}`}>{t('cat.back')}</a>
        </div>
      </div>

      <div class="dash-row mg-split rev">
        <Card title={t('cat.all')} subtitle={t('cat.count', { n: live.length, archived })} class="cat-chips-card">
          {cats.length === 0 ? (
            <Empty icon="categories" text={t('cat.none')} />
          ) : (
            <ul class="cat-chips">
              {cats.map((c) => (
                <li key={c.id} class={`cat-chip${c.archived ? ' archived' : ''}`} style={{ '--cat': c.color }} title={c.name}>
                  <span class="cat-chip-icon" aria-hidden="true">{c.icon}</span>
                  <span class="cat-chip-name">{c.name}</span>
                  {c.archived ? <Badge tone="muted">{t('cat.archivedTag')}</Badge> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t('cat.add')} class="mg-form-card">
          <div class="mg-fields one">
            <div class="field">
              <label>
                <span>{t('cat.name')}</span>
                <input type="text" value={name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
              </label>
            </div>
            <div class="mg-pair cat-pair">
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
            </div>
          </div>
          {err ? (
            <p class="error" role="alert">
              {t('add.saveFailed')}
            </p>
          ) : null}
          <div class="mg-actions">
            <Button disabled={!name.trim()} onClick={() => void add()}>
              {t('cat.add')}
            </Button>
          </div>
        </Card>
      </div>

      {hist.map(({ currency, rows }) => {
        const first = currency === currencies[0]; // actions only once, in the first table
        const columns: Column[] = [
          { key: 'name', header: t('cat.name'), class: 'c-name' },
          ...rows.map((r) => ({ key: r.periodKey, header: r.periodKey, align: 'right' as const, class: 'c-per' })),
          ...(first ? [{ key: 'act', header: t('common.actions'), align: 'right' as const, class: 'mg-act' }] : []),
        ];
        return (
          <Card key={currency} title={t('cat.history')} subtitle={currency} class="mg-table cat-hist">
            <Table
              rowHeader
              empty={t('cat.none')}
              columns={columns}
              rowProps={(i) => ({ key: cats[i].id, testId: first ? `cat-${cats[i].id}` : undefined, class: cats[i].archived ? 'archived' : undefined })}
              rows={cats.map((c) => {
                const row: Record<string, ComponentChildren> = {
                  name:
                    first && editing?.id === c.id ? (
                      <input type="text" class="cat-edit" data-edit aria-label={t('cat.name')} value={editing.name} onInput={(e) => setEditing({ id: c.id, name: e.currentTarget.value })} />
                    ) : (
                      <span class="mg-name">
                        <span class="cat-dot" aria-hidden="true" style={{ '--cat': c.color }}>
                          {c.icon}
                        </span>
                        <span class="mg-name-text">
                          <strong>{c.name}</strong>
                          {c.archived ? <small>{t('cat.archivedTag')}</small> : null}
                        </span>
                      </span>
                    ),
                };
                for (const r of rows) row[r.periodKey] = r.byCategory[c.id] ? formatAmount(r.byCategory[c.id], currency, numberFormat) : '–';
                if (first)
                  row.act = c.archived ? null : editing?.id === c.id ? (
                    <span class="mg-row-btns">
                      <Button class="sm" onClick={() => void rename()}>
                        {t('cat.save')}
                      </Button>
                      <Button variant="outline" class="sm" onClick={() => setEditing(null)}>
                        {t('tx.cancel')}
                      </Button>
                    </span>
                  ) : (
                    <span class="mg-row-btns">
                      <Button variant="ghost" class="sm" onClick={() => setEditing({ id: c.id, name: c.name })}>
                        {t('cat.rename')}
                      </Button>
                      <Button variant="ghost" class="sm mg-del" onClick={() => void archive(c.id)}>
                        {t('cat.archive')}
                      </Button>
                    </span>
                  );
                return row;
              })}
            />
          </Card>
        );
      })}
    </div>
  );
}
