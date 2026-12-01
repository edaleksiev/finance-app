import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAmount, type NumberFormat } from '../../core/money';
import { linkableTx, linkFields } from '../../domain/debtLink';
import { debtProgress } from '../../domain/debts';
import type { Debt, ID, SpaceState } from '../../domain/types';
import { t, tn } from '../../i18n';
import { todayISO } from '../../core/period';
import { useSaver } from '../components/forms';
import { isDate } from '../components/PeriodControl';
import type { ScreenEngine } from '../ctx';
import { fmtDate } from '../format';
import { Button } from '../kit/Button';
import { TxDialog } from './TxForm';

const CAP = 200;

/**
 * Picker that links existing expense transactions to a loan: each checked row gets `debtId` (+ the recurring link a
 * recorded payment would get) by `patch`, one at a time. A failure stops the run and keeps the unlinked rows checked;
 * running again is safe because a patch with the same fields changes nothing.
 */
export function DebtLinkPicker(p: { open: boolean; onClose: () => void; engine: ScreenEngine; spaceId: ID; state: SpaceState; debt: Debt; numberFormat: NumberFormat }) {
  const { debt, state } = p;
  const saver = useSaver();
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [picked, setPicked] = useState<Set<ID>>(new Set());
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (p.open && !wasOpen.current) {
      setQ(''); setFrom(''); setTo(''); setPicked(new Set()); setFailed(false); setDone(0); setTotal(0);
    }
    wasOpen.current = p.open;
  }, [p.open]);

  if (!p.open) return null;
  const fmt = (v: number) => formatAmount(v, debt.currency, p.numberFormat);
  const catName = (id?: ID) => (id ? state.category[id]?.name ?? '' : '');
  const needle = q.trim().toLowerCase();
  // a date that is not a usable date yet (incomplete or outside 2000-2100) stays a draft and filters nothing
  const fromOk = isDate(from) ? from : '';
  const toOk = isDate(to) ? to : '';
  const all = linkableTx(state, debt);
  const rows = all.filter(
    (x) =>
      (!fromOk || x.date >= fromOk) && (!toOk || x.date <= toOk) &&
      (!needle || (x.note ?? '').toLowerCase().includes(needle) || catName(x.categoryId).toLowerCase().includes(needle)),
  );
  const shown = rows.slice(0, CAP);
  const ids = new Set(all.map((x) => x.id));
  const checked = [...picked].filter((id) => ids.has(id)); // already-linked rows leave the list and the selection
  const left = debtProgress(state, debt.id, todayISO()).remainingCount;

  const toggle = (id: ID) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };

  const link = async () => {
    const todo = [...checked];
    if (todo.length === 0) return;
    setFailed(false);
    setTotal(todo.length);
    setDone(0);
    let n = 0;
    const ok = await saver.run(async () => {
      for (const id of todo) {
        const cur = p.engine.state(p.spaceId); // fresh: the period link of the previous payment is already in
        const tx = cur.tx[id];
        if (tx && !tx.debtId) {
          await p.engine.record(p.spaceId, { op: 'patch', type: 'tx', key: id, data: linkFields(cur, debt.id, tx) });
        }
        n++;
        setDone(n);
        setPicked((s) => {
          const x = new Set(s);
          x.delete(id);
          return x;
        });
      }
    });
    if (ok) p.onClose();
    else setFailed(true);
  };

  return (
    <TxDialog open={p.open} title={t('debt.link.title')} onClose={p.onClose}>
      <div class="dlp">
        <p class="dlp-intro">{t('debt.link.intro', { currency: debt.currency })}</p>
        <div class="dlp-filters">
          <div class="field dlp-search">
            <label>
              <span>{t('debt.link.search')}</span>
              <input type="search" value={q} autoComplete="off" data-autofocus onInput={(e) => setQ(e.currentTarget.value)} />
            </label>
          </div>
          <div class="field">
            <label>
              <span>{t('debt.link.from')}</span>
              <input type="date" min="2000-01-01" max="2100-12-31" value={from} onInput={(e) => setFrom(e.currentTarget.value)} />
            </label>
          </div>
          <div class="field">
            <label>
              <span>{t('debt.link.to')}</span>
              <input type="date" min="2000-01-01" max="2100-12-31" value={to} onInput={(e) => setTo(e.currentTarget.value)} />
            </label>
          </div>
        </div>
        {rows.length === 0 ? (
          <p class="dlp-empty">{t('debt.link.none', { currency: debt.currency })}</p>
        ) : (
          <ul class="dlp-list">
            {shown.map((x) => {
              const note = x.note?.trim() || t('debt.link.noNote');
              const cat = catName(x.categoryId);
              return (
                <li key={x.id}>
                  <label class={`dlp-row${x.amount === debt.installment ? ' match' : ''}`} data-testid={`link-${x.id}`}>
                    <input type="checkbox" checked={picked.has(x.id)} disabled={saver.busy} aria-label={t('debt.link.pick', { desc: `${x.date} ${note} ${fmt(x.amount)}` })} onChange={() => toggle(x.id)} />
                    <span class="dlp-main">
                      <span class="dlp-note">{note}</span>
                      <small>{fmtDate(x.date, { day: 'numeric', month: 'short', year: 'numeric' })}{cat ? ` · ${cat}` : ''}</small>
                    </span>
                    <span class="dlp-amt">{fmt(x.amount)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {rows.length > CAP ? <p class="dlp-capped">{t('debt.link.capped', { n: CAP })}</p> : null}
        {checked.length > left ? <p class="dlp-warn" role="status">{t('debt.link.over', { left, n: checked.length })}</p> : null}
        {saver.busy ? <p class="dlp-progress" role="status">{t('debt.link.progress', { done, n: total })}</p> : null}
        {failed ? <p class="error" role="alert">{t('debt.link.failed', { done, n: total })}</p> : null}
        <div class="mg-actions">
          <Button disabled={saver.busy || checked.length === 0} onClick={() => void link()}>{tn('debt.link.btn', checked.length)}</Button>
          <Button variant="outline" disabled={saver.busy} onClick={p.onClose}>{t('common.cancel')}</Button>
        </div>
      </div>
    </TxDialog>
  );
}
