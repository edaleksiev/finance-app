import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAmount, type Currency, type Minor, type NumberFormat } from '../../core/money';
import { carryOver } from '../../domain/outlook';
import type { Category, ID, SpaceState } from '../../domain/types';
import { t, tn } from '../../i18n';
import { useRangeState } from '../components/PeriodControl';
import { personName, spaceName, useCtx, userSpaceIds, type ScreenCtx } from '../ctx';
import { exportRows, rowsFileName } from '../../export/rows';
import { deleteRows } from '../deleteRows';
import { downloadBlob } from '../download';
import { fmtDate } from '../format';
import { useBreakpoint, useScope } from '../hooks';
import { Icon, type IconName } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Empty } from '../kit/Empty';
import { Modal } from '../kit/Modal';
import { Sheet } from '../kit/Sheet';
import { Table, type Column } from '../kit/Table';
import { go, useRoute } from '../router';
import { useApp } from '../store';
import { TxDialog, TxEdit, TxForm, validDate } from './TxForm';

type Kind = 'expense' | 'income' | 'transfer' | 'exchange';
const KINDS: Kind[] = ['expense', 'income', 'transfer', 'exchange'];
const KIND_ICON: Record<Kind, IconName> = { expense: 'expense', income: 'income', transfer: 'transfer', exchange: 'exchange' };
const KIND_TONE = { expense: 'coral', income: 'green', transfer: 'blue', exchange: 'purple' } as const;

interface Row {
  key: string;
  spaceId: ID;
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

function rowsOf(spaceId: ID, s: SpaceState): Row[] {
  const out: Row[] = [];
  const key = (id: ID) => `${spaceId}:${id}`;
  for (const x of Object.values(s.tx))
    out.push({ key: key(x.id), spaceId, kind: x.kind, id: x.id, date: x.date, amount: x.amount, currency: x.currency, categoryId: x.categoryId, note: x.note, enteredBy: x.enteredBy });
  for (const x of Object.values(s.transfer))
    out.push({
      key: key(x.id), spaceId, kind: 'transfer', id: x.id, date: x.date, amount: x.amount, currency: x.currency, note: x.note, enteredBy: x.enteredBy,
      direction: x.direction, counterpartSpaceId: x.counterpartSpaceId, transferId: x.transferId,
    });
  for (const x of Object.values(s.exchange))
    out.push({ key: key(x.id), spaceId, kind: 'exchange', id: x.id, date: x.date, amount: x.fromAmount, currency: x.fromCurrency, toAmount: x.toAmount, toCurrency: x.toCurrency, note: x.note, enteredBy: x.enteredBy });
  return out;
}

const cmpDesc = (a: Row, b: Row) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.key < b.key ? 1 : a.key > b.key ? -1 : 0);
const negative = (r: Row) => r.kind === 'expense' || (r.kind === 'transfer' && r.direction === 'out');

/** Per-currency sums, never mixed. */
type Sums = Record<Currency, Minor>;
const addTo = (m: Sums, c: Currency, v: Minor) => {
  m[c] = (m[c] ?? 0) + v;
};

function AmountCell(p: { r: Row; f: NumberFormat }) {
  const { r, f } = p;
  if (r.kind === 'exchange')
    return (
      <span class="txp-amt xch">
        <span>{formatAmount(r.amount, r.currency, f)}</span>
        <span>→ {formatAmount(r.toAmount ?? 0, r.toCurrency ?? '', f)}</span>
      </span>
    );
  const v = negative(r) ? -r.amount : r.amount;
  return <span class={`txp-amt k-${r.kind}${v > 0 ? ' pos' : ''}`}>{(v > 0 ? '+' : '') + formatAmount(v, r.currency, f)}</span>;
}

function SumCard(p: { label: string; hint: string; tone: 'green' | 'coral' | 'blue' | 'purple'; icon: IconName; lines: string[]; testId: string }) {
  return (
    <div class={`k-stat tone-${p.tone}`} data-testid={p.testId}>
      <span class="k-stat-icon">
        <Icon name={p.icon} />
      </span>
      <div class="k-stat-body">
        <div class="k-stat-label">{p.label}</div>
        {p.lines.map((l, i) => (
          <div key={i} class={`k-stat-value${i > 0 ? ' more' : ''}`}>
            {l}
          </div>
        ))}
        <div class="k-stat-hint">{p.hint}</div>
      </div>
    </div>
  );
}

/** Row "more" menu: Edit and Delete. Closes on outside press and Esc. */
function RowMenu(p: { onEdit: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', on);
    box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
    return () => document.removeEventListener('pointerdown', on);
  }, [open]);
  // focus goes back to the trigger first, so the dialog opened from here returns focus to it when it closes
  const pick = (fn: () => void) => {
    box.current?.querySelector<HTMLElement>('button')?.focus();
    setOpen(false);
    fn();
  };
  return (
    <div
      class="txp-menu"
      ref={box}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          box.current?.querySelector<HTMLElement>('button')?.focus();
        }
      }}
    >
      <button type="button" class="k-icon-btn" aria-label={t('tx.moreActions')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" />
      </button>
      {open ? (
        <div class="txp-menu-pop" role="menu">
          <button type="button" role="menuitem" onClick={() => pick(p.onEdit)}>
            {t('tx.menuEdit')}
          </button>
          <button type="button" role="menuitem" class="danger" onClick={() => pick(p.onDelete)}>
            {t('tx.delete')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function Transactions(p: ScreenCtx) {
  const ctx = useCtx(p);
  const route = useRoute();
  const { spaceIds } = useScope(p.session);
  const bp = useBreakpoint();
  const app = useApp();
  const single = spaceIds.length === 1 ? spaceIds[0] : null;
  const startDay = (single && ctx?.engine.state(single).meta?.periodStartDay) || 1;
  // period or custom dates, kept in the URL (?p=, ?from=&to=, ?date=); hash-only links apply again on the open page
  const sel = useRangeState({ startDay, openEnds: true });
  const qDate = route.query.date && validDate(route.query.date) ? route.query.date : '';
  const [fCat, setFCat] = useState(route.query.category ?? '');
  const [fMember, setFMember] = useState('');
  const [fType, setFType] = useState('');
  const [fSpace, setFSpace] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<{ row: Row; confirm: boolean } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Map<string, Row>>(new Map());
  const [bulkCat, setBulkCat] = useState('');
  const [bulkErr, setBulkErr] = useState(false);
  const bulkBusy = useRef(false);
  // bulk delete: the confirm dialog, progress while deleting, and the failure of the last attempt
  const [delOpen, setDelOpen] = useState(false);
  const [delProgress, setDelProgress] = useState<{ done: number; total: number } | null>(null);
  const [delErr, setDelErr] = useState(false);
  const delBusy = useRef(false);
  // Excel export of the listed rows; on a shared computer (not trusted) a confirm comes first
  const [xlConfirm, setXlConfirm] = useState(false);
  const [xlErr, setXlErr] = useState(false);
  // links into an open page (category) change only the hash: apply them again
  useEffect(() => {
    setFCat(route.query.category ?? '');
  }, [route.query.category]);
  useEffect(() => {
    setPicked(new Map());
    setBulkErr(false);
    setDelErr(false);
  }, [fCat, fMember, fType, fSpace, q, sel.range.start, sel.range.end, spaceIds.join()]);

  const engine = ctx?.engine;
  const from = sel.range.start;
  const to = sel.range.end;
  const shownSpaces = fSpace && spaceIds.includes(fSpace) ? [fSpace] : spaceIds;
  const needle = q.trim().toLowerCase();
  const rows = !engine
    ? []
    : shownSpaces
        .flatMap((id) => rowsOf(id, engine.state(id)))
        .filter((r) => (!from || r.date >= from) && (!to || r.date <= to))
        .filter((r) => !fType || r.kind === fType)
        .filter((r) => !fCat || (r.kind !== 'income' && r.categoryId === fCat))
        .filter((r) => !fMember || r.enteredBy === fMember)
        .filter((r) => !needle || (r.note ?? '').toLowerCase().includes(needle))
        .sort(cmpDesc);

  if (!ctx || !engine) return null;
  const { numberFormat } = ctx;
  const fmt = (v: Minor, c: Currency) => formatAmount(v, c, numberFormat);
  const states = new Map(spaceIds.map((id) => [id, engine.state(id)] as const));
  const stateOf = (id: ID) => states.get(id) ?? engine.state(id);
  const nameOf = (id: ID) => spaceName(engine.state(id), id);
  const members = new Map<ID, string>();
  for (const s of states.values()) for (const m of s.meta?.members ?? []) if (!members.has(m.userId)) members.set(m.userId, m.displayName);
  const memberName = (id: ID) => personName(members.get(id));
  const exportList = () => {
    setXlConfirm(false);
    try {
      // same texts as the list's category column (catLabel), except '' for transfers and exchanges
      const catName = (r: Row) => (r.kind === 'transfer' || r.kind === 'exchange' ? '' : catLabel(r));
      downloadBlob(exportRows(rows, { space: (r) => nameOf(r.spaceId), category: catName, member: (r) => memberName(r.enteredBy) }), rowsFileName(from, to));
      setXlErr(false);
    } catch {
      setXlErr(true);
    }
  };
  const visibleTo = (spaceId: ID) => (stateOf(spaceId).meta?.members ?? []).map((m) => m.displayName).join(', ');
  const catOf = (r: Row): Category | undefined => (r.kind !== 'income' && r.categoryId ? stateOf(r.spaceId).category[r.categoryId] : undefined);
  const catsOf = (id: ID) => Object.values(stateOf(id).category).filter((c) => !c.archived);

  // ---- summary of the filtered rows, per currency
  const income: Sums = {};
  const expense: Sums = {};
  const transfers: Sums = {};
  const seenTransfer = new Set<string>();
  for (const r of rows) {
    if (r.kind === 'income') addTo(income, r.currency, r.amount);
    else if (r.kind === 'expense') addTo(expense, r.currency, r.amount);
    else if (r.kind === 'transfer') {
      // both legs of a transfer between two listed spaces are one movement
      const k = r.transferId ?? r.key;
      if (seenTransfer.has(k)) continue;
      seenTransfer.add(k);
      addTo(transfers, r.currency, r.amount);
    }
  }
  const baseCur = stateOf(shownSpaces[0] ?? '').meta?.baseCurrency ?? 'EUR';
  // the scope's base currency first, then the others alphabetically (never ordered by amount)
  const lines = (m: Sums) => {
    const e = Object.entries(m).sort(([a], [b]) => (a === baseCur ? -1 : b === baseCur ? 1 : a.localeCompare(b)));
    return e.length === 0 ? [fmt(0, baseCur)] : e.map(([c, v]) => fmt(v, c));
  };

  // balance at the day before the range starts (signed, per currency), for the shown spaces; open start = nothing before
  const carry: Sums = from ? { ...carryOver(shownSpaces.map((id) => ({ id, state: stateOf(id) })), from) } : {};
  const carryLines = () => {
    const e = Object.entries(carry).sort(([a], [b]) => (a === baseCur ? -1 : b === baseCur ? 1 : a.localeCompare(b)));
    return e.length === 0 ? [fmt(0, baseCur)] : e.map(([c, v]) => (v > 0 ? '+' : '') + fmt(v, c));
  };

  // ---- selection: every kind, across spaces. Bulk set category: expense rows of one space only.
  const pickedRows = [...picked.values()];
  const pickedExpenses = pickedRows.filter((x) => x.kind === 'expense');
  const expenseSpaces = new Set(pickedExpenses.map((x) => x.spaceId));
  const bulkSpace = pickedExpenses[0]?.spaceId ?? single ?? (fSpace || undefined);
  const bulkCats = bulkSpace ? catsOf(bulkSpace) : [];
  // a chosen category counts only while it belongs to the space of the selected expenses
  const catId = bulkCats.some((c) => c.id === bulkCat) ? bulkCat : '';
  // a raw choice that no longer fits the selection is dropped, so it cannot silently return later
  useEffect(() => {
    if (bulkCat && catId === '') setBulkCat('');
  }, [bulkCat, catId]);
  const catBlocked = expenseSpaces.size > 1 || (picked.size > 0 && pickedExpenses.length === 0);
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.key));
  const toggleAll = () => setPicked(allPicked ? new Map() : new Map(rows.map((r) => [r.key, r] as const)));
  const canPick = (_r: Row) => true;
  const toggle = (r: Row) =>
    setPicked((s) => {
      const n = new Map(s);
      if (n.has(r.key)) n.delete(r.key);
      else n.set(r.key, r);
      return n;
    });
  const applyBulk = async () => {
    if (!catId || catBlocked || bulkBusy.current) return;
    bulkBusy.current = true;
    setBulkErr(false);
    try {
      for (const r of pickedExpenses) {
        await engine.record(r.spaceId, { op: 'patch', type: 'tx', key: r.id, data: { categoryId: catId } });
        setPicked((s) => {
          const n = new Map(s);
          n.delete(r.key);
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

  // ---- bulk delete (the not yet deleted rows stay selected on failure; a retry continues)
  const closeDel = () => {
    if (delBusy.current) return;
    setDelOpen(false);
    setDelErr(false);
  };
  // the other leg of a picked transfer is deleted with it, even when a filter hides it (listed once per transfer)
  const hiddenLegs = (list: Row[]) => {
    const out: { i: number; spaceId: ID; leg: { date: string; currency: Currency; direction: 'in' | 'out'; amount: Minor } }[] = [];
    const seen = new Set<string>();
    const keys = new Set(list.map((r) => r.key));
    list.forEach((r, i) => {
      if (r.kind !== 'transfer' || !r.counterpartSpaceId || !r.transferId) return;
      const other = Object.values(stateOf(r.counterpartSpaceId).transfer).find((l) => l.transferId === r.transferId);
      const k = other ? `${r.counterpartSpaceId}:${other.id}` : '';
      if (!other || keys.has(k) || seen.has(k)) return;
      seen.add(k);
      out.push({ i, spaceId: r.counterpartSpaceId, leg: other });
    });
    return out;
  };
  const runDelete = async () => {
    if (delBusy.current || picked.size === 0) return;
    delBusy.current = true;
    setDelErr(false);
    const visible = new Set(rows.map((r) => r.key));
    const list = [...picked.values()].filter((r) => visible.has(r.key));
    if (list.length === 0) {
      delBusy.current = false;
      setPicked(new Map());
      setDelOpen(false);
      return;
    }
    const hidden = hiddenLegs(list);
    // progress counts the hidden legs too: a row's leg is done together with the row
    const shown = (done: number) => done + hidden.filter((h) => h.i < done).length;
    setDelProgress({ done: 0, total: list.length + hidden.length });
    try {
      const res = await deleteRows(engine, list, (done) => setDelProgress({ done: shown(done), total: list.length + hidden.length }));
      const left = res.failedAt === null ? [] : list.slice(res.failedAt);
      setPicked(new Map(left.map((r) => [r.key, r] as const)));
      if (res.failedAt === null) setDelOpen(false);
      else setDelErr(true);
    } finally {
      delBusy.current = false;
      setDelProgress(null);
    }
  };
  const delSummary = () => {
    const perSpace = new Map<ID, number>();
    const totals: Sums = {};
    const linked = new Map<ID, number>();
    let lo = '';
    let hi = '';
    for (const r of pickedRows) {
      perSpace.set(r.spaceId, (perSpace.get(r.spaceId) ?? 0) + 1);
      if (!lo || r.date < lo) lo = r.date;
      if (!hi || r.date > hi) hi = r.date;
      if (r.kind === 'exchange') {
        addTo(totals, r.currency, -r.amount);
        if (r.toCurrency && r.toAmount !== undefined) addTo(totals, r.toCurrency, r.toAmount);
      } else addTo(totals, r.currency, negative(r) ? -r.amount : r.amount);
    }
    for (const h of hiddenLegs(pickedRows)) {
      linked.set(h.spaceId, (linked.get(h.spaceId) ?? 0) + 1);
      perSpace.set(h.spaceId, (perSpace.get(h.spaceId) ?? 0) + 1);
      if (!lo || h.leg.date < lo) lo = h.leg.date;
      if (!hi || h.leg.date > hi) hi = h.leg.date;
      addTo(totals, h.leg.currency, h.leg.direction === 'out' ? -h.leg.amount : h.leg.amount);
    }
    const cur = Object.entries(totals).sort(([a], [b]) => (a === baseCur ? -1 : b === baseCur ? 1 : a.localeCompare(b)));
    return { perSpace: [...perSpace], cur, lo, hi, linked: [...linked] };
  };

  // ---- add form, driven by the route (?add=1, ?date=)
  const addOpen = route.query.add === '1';
  const openAdd = () => {
    // keeps the selected period / dates and filters of the URL
    const qs = new URLSearchParams({ add: '1' });
    for (const [k, v] of Object.entries(route.query)) if (k !== 'add') qs.set(k, v);
    go('/transactions?' + qs.toString());
  };
  const closeAdd = () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(route.query)) if (k !== 'add') qs.set(k, v);
    const s = qs.toString();
    go('/transactions' + (s ? '?' + s : ''));
  };

  // ---- descriptions
  const kindLabel = (r: Row) =>
    r.kind === 'transfer' ? t(r.direction === 'in' ? 'tx.transferIn' : 'tx.transferOut') : t(`tx.type.${r.kind}` as const);
  const catLabel = (r: Row) => {
    if (r.kind === 'transfer' || r.kind === 'exchange') return '—';
    const c = catOf(r);
    if (r.kind === 'income') return t('tx.type.income');
    return c ? c.name : t('tx.uncategorized');
  };
  const titleOf = (r: Row) => {
    if (r.note?.trim()) return r.note.trim();
    if (r.kind === 'transfer' || r.kind === 'exchange') return kindLabel(r);
    const c = catOf(r);
    return c ? c.name : r.kind === 'income' ? t('tx.type.income') : t('tx.uncategorized');
  };
  // a counterpart space the user does not hold is never named
  const held = userSpaceIds(ctx.session);
  const subOf = (r: Row) =>
    r.kind === 'transfer' && r.counterpartSpaceId
      ? held.includes(r.counterpartSpaceId)
        ? t('tx.counterpart', { space: nameOf(r.counterpartSpaceId) })
        : t('tx.counterpartOther')
      : null;
  const iconOf = (r: Row) => {
    const c = catOf(r);
    return (
      <span
        class={`txp-icon k-${r.kind}${r.kind === 'transfer' && r.direction === 'in' ? ' in' : ''}`}
        style={c?.color ? { background: `color-mix(in srgb, ${c.color} 16%, var(--card))` } : undefined}
        aria-hidden="true"
      >
        {c?.icon ? <span class="txp-emoji">{c.icon}</span> : <Icon name={KIND_ICON[r.kind]} size={18} />}
      </span>
    );
  };
  const edit = (r: Row, confirm = false) => {
    if (!selecting) setEditing({ row: r, confirm });
  };
  const pickBox = (r: Row) =>
    selecting ? (
      <label class="txp-pickbox">
        <input type="checkbox" aria-label={titleOf(r)} disabled={!canPick(r)} checked={picked.has(r.key)} onChange={() => toggle(r)} />
      </label>
    ) : null;

  // ---- filters
  const catOptions = (id: ID) =>
    catsOf(id).map((c) => (
      <option key={c.id} value={c.id}>
        {c.icon} {c.name}
      </option>
    ));
  const multi = spaceIds.length > 1;
  const heading = single ? nameOf(single) : t('dash.allSpaces');
  // ---- list: table on tablet/desktop, cards grouped by day on a phone
  const columns: Column[] = [
    ...(selecting ? [{ key: 'sel', header: t('tx.col.select'), class: 'c-sel' }] : []),
    { key: 'desc', header: t('tx.col.description'), class: 'c-desc' },
    { key: 'type', header: t('tx.col.type'), class: 'c-type' },
    { key: 'cat', header: t('tx.col.category'), class: 'c-cat' },
    { key: 'member', header: t('tx.col.member'), class: 'c-member' },
    ...(multi ? [{ key: 'space', header: t('tx.col.space'), class: 'c-space' }] : []),
    { key: 'date', header: t('tx.col.date'), class: 'c-date' },
    { key: 'amount', header: t('tx.col.amount'), align: 'right' as const, class: 'c-amt' },
    { key: 'act', header: t('tx.col.actions'), class: 'c-act' },
  ];
  const tableRows = rows.map((r) => {
    const sub = subOf(r);
    return {
      sel: pickBox(r),
      desc: (
        <>
          <button type="button" class="txp-desc" onClick={() => edit(r)}>
            {iconOf(r)}
            <span class="txp-text">
              <span class="txp-title">{titleOf(r)}</span>
              {sub ? <span class="txp-sub">{sub}</span> : null}
              <span class="txp-sub txp-by">{t('tx.enteredBy', { name: memberName(r.enteredBy) })}</span>
            </span>
          </button>
          <span class="sr-only">{t('tx.visibleTo', { names: visibleTo(r.spaceId) })}</span>
        </>
      ),
      type: <Badge tone={KIND_TONE[r.kind]}>{kindLabel(r)}</Badge>,
      cat: <span class="txp-cell">{catLabel(r)}</span>,
      member: <span class="txp-cell">{memberName(r.enteredBy)}</span>,
      space: <span class="txp-cell">{nameOf(r.spaceId)}</span>,
      date: <span class="txp-cell">{fmtDate(r.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span>,
      amount: <AmountCell r={r} f={numberFormat} />,
      act: <RowMenu onEdit={() => edit(r)} onDelete={() => edit(r, true)} />,
    };
  });

  const days: { date: string; rows: Row[] }[] = [];
  for (const r of rows) {
    const last = days[days.length - 1];
    if (last && last.date === r.date) last.rows.push(r);
    else days.push({ date: r.date, rows: [r] });
  }
  const phoneList = (
    <div class="txp-days">
      {days.map((d) => (
        <section key={d.date} class="txp-day">
          <h3 class="txp-day-head">
            <time dateTime={d.date}>{fmtDate(d.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</time>
          </h3>
          <ul class="txp-cards">
            {d.rows.map((r) => {
              const sub = subOf(r);
              return (
                <li key={r.key} class="txp-card-row" data-testid={`tx-${r.id}`}>
                  {pickBox(r)}
                  <button type="button" class="txp-card" onClick={() => edit(r)}>
                    {iconOf(r)}
                    <span class="txp-text">
                      <span class="txp-title">{titleOf(r)}</span>
                      <span class="txp-meta">
                        <span>{sub ?? (r.kind === 'expense' || r.kind === 'income' ? catLabel(r) : kindLabel(r))}</span>
                        {multi ? <span class="txp-chip">{nameOf(r.spaceId)}</span> : null}
                        <span class="by">{t('tx.enteredBy', { name: memberName(r.enteredBy) })}</span>
                      </span>
                    </span>
                    <AmountCell r={r} f={numberFormat} />
                  </button>
                  <span class="sr-only">{t('tx.visibleTo', { names: visibleTo(r.spaceId) })}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );

  const ed = editing?.row;
  return (
    <div class="dash txp">
      <div class="dash-head txp-head">
        <div class="dash-head-text">
          <h2 class="dash-title">{heading}</h2>
          <p class="dash-period">
            <Icon name="calendar" size={16} />
            {sel.label}
          </p>
        </div>
        <div class="dash-head-actions txp-head-actions">
          {sel.control}
          <Button class="dash-add" onClick={openAdd}>
            <Icon name="plus" size={18} />
            {t('home.add')}
          </Button>
        </div>
      </div>

      <div class="dash-stats txp-sums" data-testid="sums">
        <SumCard testId="sum-carry" label={t('dash.carryOver')} hint={t('tx.sum.carryHint')} tone="blue" icon="transfer" lines={carryLines()} />
        <SumCard testId="sum-income" label={t('tx.sum.income')} hint={t('tx.sum.filterHint')} tone="green" icon="income" lines={lines(income)} />
        <SumCard testId="sum-expense" label={t('tx.sum.expense')} hint={t('tx.sum.filterHint')} tone="coral" icon="expense" lines={lines(expense)} />
        <SumCard testId="sum-transfer" label={t('tx.sum.transfers')} hint={t('tx.sum.filterHint')} tone="blue" icon="transfer" lines={lines(transfers)} />
        <SumCard testId="sum-count" label={t('tx.sum.count')} hint={t('tx.sum.countHint')} tone="purple" icon="transactions" lines={[String(rows.length)]} />
      </div>

      <section class="k-card txp-list">
        <header class="k-card-head txp-list-head">
          <h2 class="k-card-title">{t('tx.subtitle', { n: rows.length })}</h2>
          <div class="k-card-action">
            <Button variant="outline" class="txp-export" disabled={rows.length === 0} onClick={() => (app.settings.mode === 'trusted' ? exportList() : setXlConfirm(true))}>
              <Icon name="download" size={18} />
              <span>{t('tx.export')}</span>
            </Button>
            <Button
              variant={selecting ? 'primary' : 'outline'}
              class="txp-select"
              onClick={() => {
                setSelecting(!selecting);
                setPicked(new Map());
              }}
            >
              {selecting ? t('tx.selectDone') : t('tx.select')}
            </Button>
          </div>
        </header>
        {xlConfirm ? (
          <div class="note txp-xl-confirm" role="alertdialog" aria-label={t('settings.downloadWarnTitle')}>
            <p>{t('settings.downloadWarn')}</p>
            <div class="row">
              <Button onClick={exportList}>{t('settings.downloadAnyway')}</Button>
              <Button variant="outline" onClick={() => setXlConfirm(false)}>{t('common.cancel')}</Button>
            </div>
          </div>
        ) : null}
        {xlErr ? <p class="error" role="alert">{t('tx.exportFailed')}</p> : null}
        <div class="txp-tools" role="search">
          <label class="txp-search">
            <Icon name="search" size={18} />
            <input type="search" aria-label={t('tx.search')} placeholder={t('tx.search')} value={q} onInput={(e) => setQ(e.currentTarget.value)} />
          </label>
          <select aria-label={t('tx.filterType')} value={fType} onChange={(e) => setFType(e.currentTarget.value)}>
            <option value="">
              {t('tx.filterType')}: {t('tx.all')}
            </option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`tx.type.${k}` as const)}
              </option>
            ))}
          </select>
          {multi ? (
            <select aria-label={t('tx.filterSpace')} value={fSpace} onChange={(e) => setFSpace(e.currentTarget.value)}>
              <option value="">
                {t('tx.filterSpace')}: {t('tx.all')}
              </option>
              {spaceIds.map((id) => (
                <option key={id} value={id}>
                  {nameOf(id)}
                </option>
              ))}
            </select>
          ) : null}
          <select aria-label={t('tx.filterCategory')} value={fCat} onChange={(e) => setFCat(e.currentTarget.value)}>
            <option value="">
              {t('tx.filterCategory')}: {t('tx.all')}
            </option>
            {shownSpaces.length > 1
              ? shownSpaces.map((id) => (
                  <optgroup key={id} label={nameOf(id)}>
                    {catOptions(id)}
                  </optgroup>
                ))
              : shownSpaces.map((id) => catOptions(id))}
          </select>
          <select aria-label={t('tx.filterMember')} value={fMember} onChange={(e) => setFMember(e.currentTarget.value)}>
            <option value="">
              {t('tx.filterMember')}: {t('tx.all')}
            </option>
            {[...members].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>

        {selecting ? (
          <div class="txp-bulk">
            <span class="txp-bulk-n">{t('tx.selected', { n: picked.size })}</span>
            <select aria-label={t('tx.setCategory')} value={catId} disabled={catBlocked} onChange={(e) => setBulkCat(e.currentTarget.value)}>
              <option value="">{t('tx.chooseCategory')}</option>
              {bulkCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
            <Button disabled={!catId || catBlocked || picked.size === 0} onClick={() => void applyBulk()}>
              {t('tx.apply')}
            </Button>
            {catBlocked ? <span class="txp-bulk-hint">{t('tx.bulkOneSpace')}</span> : null}
            <span class="txp-bulk-spacer" />
            <Button variant="outline" disabled={rows.length === 0} onClick={toggleAll}>
              {allPicked ? t('tx.clearSelection') : t('tx.selectAll', { n: rows.length })}
            </Button>
            <Button class="danger" disabled={picked.size === 0} onClick={() => {
                // a picked row that is no longer in the list (scope, filter or data changed) is never offered
                const live = new Map([...picked].filter(([k]) => rows.some((r) => r.key === k)));
                if (live.size !== picked.size) setPicked(live);
                if (live.size === 0) return;
                setDelErr(false);
                setDelOpen(true);
              }}>
              {t('tx.deleteSelected')}
            </Button>
          </div>
        ) : null}

        {bulkErr ? (
          <p class="error" role="alert">
            {t('add.saveFailed')}
          </p>
        ) : null}

        {rows.length === 0 ? (
          <Empty icon="transactions" text={t('tx.empty')} />
        ) : bp === 'phone' ? (
          phoneList
        ) : (
          <Table
            class="txp-table"
            columns={columns}
            rows={tableRows}
            empty={t('tx.empty')}
            rowProps={(i) => ({ key: rows[i].key, testId: `tx-${rows[i].id}`, class: picked.has(rows[i].key) ? 'picked' : undefined })}
          />
        )}
      </section>

      <BulkDeleteDialog
        open={delOpen && picked.size > 0}
        onClose={closeDel}
        busy={delProgress}
        failed={delErr}
        selected={picked.size}
        summary={delOpen ? delSummary() : { perSpace: [], cur: [], lo: '', hi: '', linked: [] }}
        nameOf={nameOf}
        fmt={fmt}
        onConfirm={() => void runDelete()}
      />
      <TxDialog open={addOpen} title={t('home.add')} onClose={closeAdd}>
        {addOpen ? <TxForm engine={p.engine} session={p.session} initialDate={qDate || undefined} /> : null}
      </TxDialog>
      <TxDialog open={!!ed} title={t('tx.edit')} onClose={() => setEditing(null)}>
        {ed ? (
          <TxEdit
            key={ed.key + String(editing?.confirm)}
            row={ed}
            state={stateOf(ed.spaceId)}
            engine={engine}
            decimal={numberFormat.decimal}
            visibleTo={visibleTo(ed.spaceId)}
            confirmFirst={editing?.confirm}
            onClose={() => setEditing(null)}
          />
        ) : null}
      </TxDialog>
    </div>
  );
}

/** Confirm dialog of "Delete selected": what will go, a backup hint, and progress; not dismissible while deleting. */
function BulkDeleteDialog(p: {
  open: boolean;
  onClose: () => void;
  busy: { done: number; total: number } | null;
  failed: boolean;
  /** rows selected (the dialog's headline and button also count the hidden linked legs) */
  selected: number;
  summary: { perSpace: [ID, number][]; cur: [string, Minor][]; lo: string; hi: string; linked: [ID, number][] };
  nameOf: (id: ID) => string;
  fmt: (v: Minor, c: Currency) => string;
  onConfirm: () => void;
}) {
  const bp = useBreakpoint();
  const Box = bp === 'phone' ? Sheet : Modal;
  const { perSpace, cur, lo, hi, linked } = p.summary;
  const n = p.selected + linked.reduce((a, [, k]) => a + k, 0);
  const day = (d: string) => (d ? fmtDate(d, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  return (
    <Box open={p.open} title={t('tx.bulkDelTitle')} onClose={p.onClose} dismissible={!p.busy} class="txp-deldlg">
      <div class="txp-del">
        <p class="txp-del-n">{tn('tx.bulkDelCount', n)}</p>
        <ul class="txp-del-list">
          {perSpace.map(([id, n]) => (
            <li key={id}>{t('tx.bulkDelSpace', { space: p.nameOf(id), n })}</li>
          ))}
        </ul>
        {linked.length > 0 ? (
          <p class="txp-del-linked">
            {t('tx.bulkDelLinked', { n: linked.reduce((a, [, c]) => a + c, 0), spaces: linked.map(([id]) => p.nameOf(id)).join(', ') })}
          </p>
        ) : null}
        <p class="txp-del-range">{t('tx.bulkDelRange', { from: day(lo), to: day(hi) })}</p>
        <div>
          <p class="txp-del-label">{t('tx.bulkDelTotals')}</p>
          <ul class="txp-del-list">
            {cur.map(([c, v]) => (
              <li key={c}>{(v > 0 ? '+' : '') + p.fmt(v, c)}</li>
            ))}
          </ul>
        </div>
        <p class="txp-del-warn">{t('tx.bulkDelWarn')}</p>
        {p.busy ? null : (
          <a class="txp-del-backup" href="#/settings">
            {t('tx.bulkDelBackup')}
          </a>
        )}
        {p.busy ? (
          <p role="status" class="note">
            {t('tx.bulkDelProgress', { done: p.busy.done, total: p.busy.total })}
          </p>
        ) : null}
        {p.failed && !p.busy ? (
          <p class="error" role="alert">
            {t('tx.bulkDelFailed', { n: p.selected })}
          </p>
        ) : null}
        <div class="txf-actions">
          <span class="txf-spacer" />
          <Button variant="outline" disabled={!!p.busy} onClick={p.onClose}>
            {t('tx.cancel')}
          </Button>
          <Button class="danger" disabled={!!p.busy || p.selected === 0} onClick={p.onConfirm}>
            {p.failed ? t('tx.bulkDelRetry') : tn('tx.bulkDelConfirm', n)}
          </Button>
        </div>
      </div>
    </Box>
  );
}
