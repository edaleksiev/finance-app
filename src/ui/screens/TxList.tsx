import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatAmount, parseAmount, type Currency, type Minor, type NumberFormat } from '../../core/money';
import { periodOf, shiftPeriod, todayISO } from '../../core/period';
import type { Category, ID, SpaceState } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, plainAmount } from '../components/Amount';
import { spaceName, useCtx, type ScreenCtx, type ScreenEngine } from '../ctx';

type Kind = 'expense' | 'income' | 'transfer' | 'exchange';
interface Row {
  kind: Kind;
  id: ID;
  date: string;
  amount: Minor;
  currency: Currency;
  toAmount?: Minor;
  toCurrency?: Currency;
  categoryId?: ID;
  note?: string;
  enteredBy: ID;
  direction?: 'out' | 'in';
  counterpartSpaceId?: ID;
  transferId?: ID;
}

function rowsOf(s: SpaceState): Row[] {
  const out: Row[] = [];
  for (const x of Object.values(s.tx)) out.push({ kind: x.kind, id: x.id, date: x.date, amount: x.amount, currency: x.currency, categoryId: x.categoryId, note: x.note, enteredBy: x.enteredBy });
  for (const x of Object.values(s.transfer)) out.push({ kind: 'transfer', id: x.id, date: x.date, amount: x.amount, currency: x.currency, note: x.note, enteredBy: x.enteredBy, direction: x.direction, counterpartSpaceId: x.counterpartSpaceId, transferId: x.transferId });
  for (const x of Object.values(s.exchange)) out.push({ kind: 'exchange', id: x.id, date: x.date, amount: x.fromAmount, currency: x.fromCurrency, toAmount: x.toAmount, toCurrency: x.toCurrency, note: x.note, enteredBy: x.enteredBy });
  return out;
}

const cmpDesc = (a: Row, b: Row) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

function amountText(r: Row, f: NumberFormat): string {
  if (r.kind === 'exchange') return `${formatAmount(r.amount, r.currency, f)} → ${formatAmount(r.toAmount ?? 0, r.toCurrency ?? '', f)}`;
  const neg = r.kind === 'expense' || (r.kind === 'transfer' && r.direction === 'out');
  return formatAmount(neg ? -r.amount : r.amount, r.currency, f);
}

export function TxList(p: ScreenCtx & { spaceId: ID }) {
  const ctx = useCtx(p);
  const [period, setPeriod] = useState<{ shift: number }>({ shift: 0 });
  const [fCat, setFCat] = useState('');
  const [fMember, setFMember] = useState('');
  const [fType, setFType] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Row | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<ID>>(new Set());
  const [bulkCat, setBulkCat] = useState('');
  const [bulkErr, setBulkErr] = useState(false);
  const bulkBusy = useRef(false);
  useEffect(() => {
    setPicked(new Set());
    setBulkErr(false);
  }, [fCat, fMember, fType, q, period.shift]);

  const state = ctx?.engine.state(p.spaceId);
  const startDay = state?.meta?.periodStartDay ?? 1;
  const cur = useMemo(() => periodOf(todayISO(), startDay), [startDay]);
  const per = period.shift === 0 ? cur : shiftPeriod(cur, period.shift, startDay);

  const rows = useMemo(() => {
    if (!state) return [];
    const needle = q.trim().toLowerCase();
    return rowsOf(state)
      .filter((r) => r.date >= per.start && r.date <= per.end)
      .filter((r) => !fType || r.kind === fType)
      .filter((r) => !fCat || r.categoryId === fCat)
      .filter((r) => !fMember || r.enteredBy === fMember)
      .filter((r) => !needle || (r.note ?? '').toLowerCase().includes(needle))
      .sort(cmpDesc);
  }, [state, per.start, per.end, fType, fCat, fMember, q]);

  if (!ctx || !state) return null;
  const { engine, numberFormat } = ctx;
  const members = state.meta?.members ?? [];
  const nameOf = (id: ID) => members.find((m) => m.userId === id)?.displayName ?? id;
  const catOf = (id?: ID): Category | undefined => (id ? state.category[id] : undefined);
  const cats = Object.values(state.category).filter((c) => !c.archived);
  const visibleTo = members.map((m) => m.displayName).join(', ');

  const days: { date: string; rows: Row[] }[] = [];
  for (const r of rows) {
    const last = days[days.length - 1];
    if (last && last.date === r.date) last.rows.push(r);
    else days.push({ date: r.date, rows: [r] });
  }

  const toggle = (id: ID) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const applyBulk = async () => {
    if (!bulkCat || bulkBusy.current) return;
    bulkBusy.current = true;
    setBulkErr(false);
    try {
      for (const id of [...picked]) {
        await engine.record(p.spaceId, { op: 'patch', type: 'tx', key: id, data: { categoryId: bulkCat } });
        setPicked((s) => {
          const n = new Set(s);
          n.delete(id);
          return n;
        });
      }
      setSelecting(false);
    } catch {
      setBulkErr(true); // the not yet patched items stay selected
    } finally {
      bulkBusy.current = false;
    }
  };

  return (
    <main class="card">
      <h1>{t('tx.title')}</h1>
      <div class="row periodbar">
        <button type="button" class="secondary" aria-label={t('tx.prev')} onClick={() => setPeriod({ shift: period.shift - 1 })}>
          ‹
        </button>
        <strong>
          {per.start} – {per.end}
        </strong>
        <button type="button" class="secondary" aria-label={t('tx.next')} onClick={() => setPeriod({ shift: period.shift + 1 })}>
          ›
        </button>
      </div>

      <div class="filters">
        <select aria-label={t('tx.filterType')} value={fType} onChange={(e) => setFType(e.currentTarget.value)}>
          <option value="">{t('tx.filterType')}: {t('tx.all')}</option>
          {(['expense', 'income', 'transfer', 'exchange'] as const).map((k) => (
            <option key={k} value={k}>
              {t(`tx.type.${k}` as const)}
            </option>
          ))}
        </select>
        <select aria-label={t('tx.filterCategory')} value={fCat} onChange={(e) => setFCat(e.currentTarget.value)}>
          <option value="">{t('tx.filterCategory')}: {t('tx.all')}</option>
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.icon} {c.name}
            </option>
          ))}
        </select>
        <select aria-label={t('tx.filterMember')} value={fMember} onChange={(e) => setFMember(e.currentTarget.value)}>
          <option value="">{t('tx.filterMember')}: {t('tx.all')}</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.displayName}
            </option>
          ))}
        </select>
        <input type="search" aria-label={t('tx.search')} placeholder={t('tx.search')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      </div>

      <div class="row">
        <button
          type="button"
          class="secondary"
          onClick={() => {
            setSelecting(!selecting);
            setPicked(new Set());
          }}
        >
          {selecting ? t('tx.selectDone') : t('tx.select')}
        </button>
        {selecting ? (
          <>
            <span>{t('tx.selected', { n: picked.size })}</span>
            <select aria-label={t('tx.setCategory')} value={bulkCat} onChange={(e) => setBulkCat(e.currentTarget.value)}>
              <option value="">{t('tx.chooseCategory')}</option>
              {cats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
            <button type="button" disabled={!bulkCat || picked.size === 0} onClick={() => void applyBulk()}>
              {t('tx.apply')}
            </button>
          </>
        ) : null}
      </div>

      {bulkErr ? (
        <p class="error" role="alert">
          {t('add.saveFailed')}
        </p>
      ) : null}
      {days.length === 0 ? <p class="note">{t('tx.empty')}</p> : null}
      {days.map((d) => (
        <section key={d.date} class="day">
          <h2>{d.date}</h2>
          <ul class="list">
            {d.rows.map((r) => {
              const cat = catOf(r.categoryId);
              const label =
                r.kind === 'transfer'
                  ? `${t(r.direction === 'in' ? 'tx.transferIn' : 'tx.transferOut')} · ${spaceName(engine.state(r.counterpartSpaceId ?? ''), r.counterpartSpaceId ?? '')}`
                  : r.kind === 'exchange'
                    ? t('tx.type.exchange')
                    : cat
                      ? `${cat.icon} ${cat.name}`
                      : t('tx.uncategorized');
              const selectable = selecting && (r.kind === 'expense' || r.kind === 'income');
              return (
                <li key={r.id} class="txrow" data-testid={`tx-${r.id}`}>
                  {selecting ? <input type="checkbox" class="pick" aria-label={label} disabled={!selectable} checked={picked.has(r.id)} onChange={() => toggle(r.id)} /> : null}
                  <button type="button" class="link rowbtn" onClick={() => !selecting && setEditing(r)}>
                    <span class="rowmain">
                      <span>{label}</span>
                      <span class={r.kind === 'expense' ? 'amt neg' : 'amt'}>{amountText(r, numberFormat)}</span>
                    </span>
                    {r.note ? <small>{r.note}</small> : null}
                    <small>{t('tx.enteredBy', { name: nameOf(r.enteredBy) })}</small>
                    <small>{t('tx.visibleTo', { names: visibleTo })}</small>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {editing ? (
        <EditSheet
          key={editing.id}
          row={editing}
          cats={cats}
          engine={engine}
          spaceId={p.spaceId}
          state={state}
          numberFormat={numberFormat}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </main>
  );
}

function EditSheet(p: { row: Row; cats: Category[]; engine: ScreenEngine; spaceId: ID; state: SpaceState; numberFormat: NumberFormat; onClose: () => void }) {
  const r = p.row;
  const editable = r.kind === 'expense' || r.kind === 'income';
  const [amount, setAmount] = useState(plainAmount(r.amount, p.numberFormat.decimal));
  const [date, setDate] = useState(r.date);
  const [categoryId, setCategoryId] = useState(r.categoryId ?? '');
  const [note, setNote] = useState(r.note ?? '');
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState(false);
  const busy = useRef(false);
  const run = async (fn: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setErr(false);
    try {
      await fn();
      p.onClose();
    } catch {
      setErr(true);
    } finally {
      busy.current = false;
    }
  };

  const minor = parseAmount(amount);
  const patch: Record<string, unknown> = {};
  if (minor !== null && minor !== r.amount) patch.amount = minor;
  if (date && date !== r.date) patch.date = date;
  if (categoryId !== (r.categoryId ?? '') && categoryId) patch.categoryId = categoryId;
  if (note !== (r.note ?? '')) patch.note = note;
  const valid = minor !== null && minor > 0 && Object.keys(patch).length > 0;

  const save = () =>
    valid
      ? run(async () => {
          await p.engine.record(p.spaceId, { op: 'patch', type: 'tx', key: r.id, data: patch });
        })
      : Promise.resolve();
  // del is idempotent, so a retry after a half-finished transfer delete simply repeats both
  const del = () =>
    run(async () => {
      const type = r.kind === 'transfer' ? 'transfer' : r.kind === 'exchange' ? 'exchange' : 'tx';
      await p.engine.record(p.spaceId, { op: 'del', type, key: r.id });
      if (r.kind === 'transfer' && r.counterpartSpaceId && r.transferId) {
        const other = Object.values(p.engine.state(r.counterpartSpaceId).transfer).find((l) => l.transferId === r.transferId);
        if (other) await p.engine.record(r.counterpartSpaceId, { op: 'del', type: 'transfer', key: other.id });
      }
    });

  return (
    <div class="sheet" role="dialog" aria-label={t('tx.edit')}>
      <h2>{t('tx.edit')}</h2>
      {editable ? (
        <>
          <AmountInput label={t('add.amount')} value={amount} onInput={setAmount} />
          <div class="field">
            <label>
              <span>{t('add.category')}</span>
              <select value={categoryId} onChange={(e) => setCategoryId(e.currentTarget.value)}>
                {!r.categoryId ? <option value="">{t('tx.uncategorized')}</option> : null}
                {p.cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.icon} {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div class="field">
            <label>
              <span>{t('add.note')}</span>
              <input type="text" value={note} onInput={(e) => setNote(e.currentTarget.value)} />
            </label>
          </div>
          <div class="field">
            <label>
              <span>{t('add.date')}</span>
              <input type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
            </label>
          </div>
        </>
      ) : (
        <p class="note">{t('tx.readOnly')}</p>
      )}
      {err ? (
        <p class="error" role="alert">
          {t('add.saveFailed')}
        </p>
      ) : null}
      {confirm ? (
        <div role="group">
          <p>{t('tx.confirmDelete')}</p>
          <div class="row">
            <button type="button" onClick={() => void del()}>
              {t('tx.confirmYes')}
            </button>
            <button type="button" class="secondary" onClick={() => setConfirm(false)}>
              {t('tx.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div class="row">
          {editable ? (
            <button type="button" disabled={!valid} onClick={() => void save()}>
              {t('tx.save')}
            </button>
          ) : null}
          <button type="button" class="secondary" onClick={() => setConfirm(true)}>
            {t('tx.delete')}
          </button>
          <button type="button" class="secondary" onClick={p.onClose}>
            {t('tx.cancel')}
          </button>
        </div>
      )}
    </div>
  );
}
