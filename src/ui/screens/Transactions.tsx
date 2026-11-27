import { useEffect, useRef, useState } from 'preact/hooks';
import { formatAmount, type Currency, type Minor, type NumberFormat } from '../../core/money';
import type { Category, ID, SpaceState } from '../../domain/types';
import { t } from '../../i18n';
import { usePeriod } from '../components/PeriodPicker';
import { personName, spaceName, useCtx, userSpaceIds, type ScreenCtx } from '../ctx';
import { dayMonth, fmtDate, periodLabel } from '../format';
import { useBreakpoint, useScope } from '../hooks';
import { Icon, type IconName } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Empty } from '../kit/Empty';
import { Table, type Column } from '../kit/Table';
import { go, useRoute } from '../router';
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
  const single = spaceIds.length === 1 ? spaceIds[0] : null;
  const startDay = (single && ctx?.engine.state(single).meta?.periodStartDay) || 1;
  const { per, shift, setShift } = usePeriod(startDay);
  const qDate = route.query.date && validDate(route.query.date) ? route.query.date : '';
  const [range, setRange] = useState<{ from: string; to: string } | null>(qDate ? { from: qDate, to: qDate } : null);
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
  // links into an open page (calendar day, category) change only the hash: apply them again
  useEffect(() => {
    setRange(qDate ? { from: qDate, to: qDate } : null);
  }, [qDate]);
  useEffect(() => {
    setFCat(route.query.category ?? '');
  }, [route.query.category]);
  useEffect(() => {
    setPicked(new Map());
    setBulkErr(false);
  }, [fCat, fMember, fType, fSpace, q, shift, range?.from, range?.to]);

  const engine = ctx?.engine;
  const from = range ? range.from : per.start;
  const to = range ? range.to : per.end;
  const shownSpaces = fSpace && spaceIds.includes(fSpace) ? [fSpace] : spaceIds;
  const needle = q.trim().toLowerCase();
  const rows = !engine
    ? []
    : shownSpaces
        .flatMap((id) => rowsOf(id, engine.state(id)))
        .filter((r) => (!from || r.date >= from) && (!to || r.date <= to))
        .filter((r) => !fType || r.kind === fType)
        .filter((r) => !fCat || r.categoryId === fCat)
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
  const visibleTo = (spaceId: ID) => (stateOf(spaceId).meta?.members ?? []).map((m) => m.displayName).join(', ');
  const catOf = (r: Row): Category | undefined => (r.categoryId ? stateOf(r.spaceId).category[r.categoryId] : undefined);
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

  // ---- selection (bulk recategorize): items of one space at a time
  const first = picked.values().next().value as Row | undefined;
  const bulkSpace = first?.spaceId ?? single ?? (fSpace || undefined);
  const bulkCats = bulkSpace ? catsOf(bulkSpace) : [];
  const canPick = (r: Row) => (r.kind === 'expense' || r.kind === 'income') && (!first || first.spaceId === r.spaceId);
  const toggle = (r: Row) =>
    setPicked((s) => {
      const n = new Map(s);
      if (n.has(r.key)) n.delete(r.key);
      else n.set(r.key, r);
      return n;
    });
  const applyBulk = async () => {
    if (!bulkCat || bulkBusy.current) return;
    bulkBusy.current = true;
    setBulkErr(false);
    try {
      for (const r of [...picked.values()]) {
        await engine.record(r.spaceId, { op: 'patch', type: 'tx', key: r.id, data: { categoryId: bulkCat } });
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

  // ---- add form, driven by the route (?add=1, ?date=)
  const addOpen = route.query.add === '1';
  const openAdd = () => {
    const qs = new URLSearchParams({ add: '1' });
    if (route.query.category) qs.set('category', route.query.category);
    if (route.query.date) qs.set('date', route.query.date);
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
  const rangeLabel = range
    ? range.from && range.to && range.from === range.to
      ? fmtDate(range.from, { day: 'numeric', month: 'long', year: 'numeric' })
      : `${range.from ? dayMonth(range.from) : '…'} – ${range.to ? fmtDate(range.to, { day: 'numeric', month: 'short', year: 'numeric' }) : '…'}`
    : periodLabel(per, startDay);

  const periodCtl = range ? (
    <div class="txp-range">
      <label class="txp-date">
        <span>{t('tx.range.from')}</span>
        <input type="date" value={range.from} onInput={(e) => setRange({ ...range, from: e.currentTarget.value })} />
      </label>
      <label class="txp-date">
        <span>{t('tx.range.to')}</span>
        <input type="date" value={range.to} onInput={(e) => setRange({ ...range, to: e.currentTarget.value })} />
      </label>
      <Button variant="outline" class="txp-range-btn" onClick={() => setRange(null)}>
        {t('tx.range.period')}
      </Button>
    </div>
  ) : (
    <div class="txp-period">
      <div class="txp-nav">
        <button type="button" class="k-icon-btn" aria-label={t('tx.prev')} onClick={() => setShift(shift - 1)}>
          <Icon name="chevronLeft" />
        </button>
        <span class="txp-nav-label" data-testid="period">
          {periodLabel(per, startDay)}
        </span>
        <button type="button" class="k-icon-btn" aria-label={t('tx.next')} onClick={() => setShift(shift + 1)}>
          <Icon name="chevronRight" />
        </button>
      </div>
      <Button variant="outline" class="txp-range-btn" onClick={() => setRange({ from: per.start, to: per.end })}>
        <Icon name="calendar" size={18} />
        <span>{t('tx.range.custom')}</span>
      </Button>
    </div>
  );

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
            {rangeLabel}
          </p>
        </div>
        <div class="dash-head-actions txp-head-actions">
          {periodCtl}
          <Button class="dash-add" onClick={openAdd}>
            <Icon name="plus" size={18} />
            {t('home.add')}
          </Button>
        </div>
      </div>

      <div class="dash-stats txp-sums" data-testid="sums">
        <SumCard testId="sum-income" label={t('tx.sum.income')} hint={t('tx.sum.filterHint')} tone="green" icon="income" lines={lines(income)} />
        <SumCard testId="sum-expense" label={t('tx.sum.expense')} hint={t('tx.sum.filterHint')} tone="coral" icon="expense" lines={lines(expense)} />
        <SumCard testId="sum-transfer" label={t('tx.sum.transfers')} hint={t('tx.sum.filterHint')} tone="blue" icon="transfer" lines={lines(transfers)} />
        <SumCard testId="sum-count" label={t('tx.sum.count')} hint={t('tx.sum.countHint')} tone="purple" icon="transactions" lines={[String(rows.length)]} />
      </div>

      <section class="k-card txp-list">
        <header class="k-card-head txp-list-head">
          <h2 class="k-card-title">{t('tx.subtitle', { n: rows.length })}</h2>
          <div class="k-card-action">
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
            <select aria-label={t('tx.setCategory')} value={bulkCat} onChange={(e) => setBulkCat(e.currentTarget.value)}>
              <option value="">{t('tx.chooseCategory')}</option>
              {bulkCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
            <Button disabled={!bulkCat || picked.size === 0} onClick={() => void applyBulk()}>
              {t('tx.apply')}
            </Button>
            {multi ? <span class="txp-bulk-hint">{t('tx.bulkOneSpace')}</span> : null}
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
