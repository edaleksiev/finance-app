import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { parseAmount, type Currency } from '../../core/money';
import { todayISO } from '../../core/period';
import { debtRecurringLink } from '../../domain/debtLink';
import { unpaidSchedule } from '../../domain/debts';
import type { Category, ID, SpaceState } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount, rateText } from '../components/Amount';
import { loadLastSpace, saveLastSpace, SpacePicker } from '../components/SpacePicker';
import { spaceName, useCtx, userSpaceIds, type ScreenCtx, type ScreenEngine } from '../ctx';
import { useBreakpoint, useScope } from '../hooks';
import { Icon, type IconName } from '../icons';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import { Sheet } from '../kit/Sheet';

export const validDate = (d: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

/** The add/edit form's frame: a centred Modal on desktop and tablet, a bottom Sheet on a phone. */
export function TxDialog(p: { open: boolean; title: string; onClose: () => void; children?: ComponentChildren }) {
  const bp = useBreakpoint();
  const Box = bp === 'phone' ? Sheet : Modal;
  return (
    <Box open={p.open} title={p.title} onClose={p.onClose} class="txf-box">
      {p.children}
    </Box>
  );
}

interface PendingTransfer {
  src: ID;
  dst: ID;
  outKey: ID;
  inKey: ID;
  leg: Record<string, unknown>;
  outDone: boolean;
}

type Mode = 'expense' | 'income' | 'transfer' | 'exchange' | 'debt';
const MODES: { mode: Mode; label: 'add.expense' | 'add.income' | 'add.transfer' | 'add.exchange' | 'add.debt'; icon: IconName }[] = [
  { mode: 'expense', label: 'add.expense', icon: 'expense' },
  { mode: 'income', label: 'add.income', icon: 'income' },
  { mode: 'transfer', label: 'add.transfer', icon: 'transfer' },
  { mode: 'exchange', label: 'add.exchange', icon: 'exchange' },
  { mode: 'debt', label: 'add.debt', icon: 'loans' },
];

/** Category tiles; `value` '' means none. Tapping the chosen one clears it. */
function CategoryGrid(p: { cats: Category[]; value: ID | ''; onChange: (id: ID | '') => void }) {
  if (p.cats.length === 0) return null;
  return (
    <div class="field txf-field">
      <span class="lbl">{t('add.category')}</span>
      <div class="txf-cats">
        {p.cats.map((c) => {
          const on = p.value === c.id;
          return (
            <button
              key={c.id}
              type="button"
              class={`txf-cat${on ? ' on' : ''}`}
              aria-pressed={on}
              style={c.color ? { '--cat': c.color } : undefined}
              onClick={() => p.onChange(on ? '' : c.id)}
            >
              <span class="txf-cat-icon" aria-hidden="true">{c.icon}</span>
              <span class="txf-cat-name">{c.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DateNote(p: { date: string; onDate: (v: string) => void; note: string; onNote: (v: string) => void }) {
  return (
    <div class="txf-pair">
      <div class="field txf-field">
        <label>
          <span>{t('add.date')}</span>
          <input type="date" value={p.date} onInput={(e) => p.onDate(e.currentTarget.value)} />
        </label>
      </div>
      <div class="field txf-field">
        <label>
          <span>{t('add.note')}</span>
          <input type="text" value={p.note} autoComplete="off" onInput={(e) => p.onNote(e.currentTarget.value)} />
        </label>
      </div>
    </div>
  );
}

/**
 * Add form: expense, income, transfer (two legs, retry-safe), exchange and debt payment. Spaces offered are the
 * scope's; a transfer may go to any other space the user holds.
 */
export function TxForm(p: ScreenCtx & { spaceId?: ID; initialDate?: string }) {
  const ctx = useCtx(p);
  const { spaceIds: scopeIds } = useScope(p.session);
  const [spaceId, setSpaceId] = useState<ID | undefined>(p.spaceId);
  const [mode, setMode] = useState<Mode>('expense');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<Currency>('');
  const [categoryId, setCategoryId] = useState<ID | ''>('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(p.initialDate && validDate(p.initialDate) ? p.initialDate : todayISO());
  const [target, setTarget] = useState<ID>('');
  const [toAmount, setToAmount] = useState('');
  const [toCurrency, setToCurrency] = useState<Currency>('');
  const [debtId, setDebtId] = useState<ID>('');
  const [status, setStatus] = useState<'' | 'saved' | 'failed' | 'partial'>('');
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const pendingTransfer = useRef<PendingTransfer | null>(null);

  const held = ctx ? userSpaceIds(ctx.session) : [];
  const options = scopeIds;
  useEffect(() => {
    if (p.spaceId !== undefined) return;
    void loadLastSpace().then((id) => setSpaceId((cur) => cur ?? (id && options.includes(id) ? id : options[0])));
  }, []);

  const sid = spaceId && options.includes(spaceId) ? spaceId : options[0];
  const state = ctx && sid ? ctx.engine.state(sid) : undefined;
  const meta = state?.meta;
  const currencies = meta?.currencies ?? [];
  const base = meta?.baseCurrency ?? currencies[0] ?? '';
  const cur = currency && currencies.includes(currency) ? currency : base;
  const cats = useMemo(() => Object.values(state?.category ?? {}).filter((c) => !c.archived), [state]);
  const targets = held.filter((id) => id !== sid);
  const tgt = targets.includes(target) ? target : targets[0] ?? '';
  const openDebts = Object.values(state?.debt ?? {}).filter((d) => !d.closed);
  const debt = state?.debt[debtId] && !state.debt[debtId].closed ? state.debt[debtId] : openDebts[0];

  if (!ctx || !sid || !state) return null;
  const { engine, session, numberFormat } = ctx;

  const minor = parseAmount(amount);
  const toMinor = parseAmount(toAmount);
  const toCur = toCurrency && currencies.includes(toCurrency) && toCurrency !== cur ? toCurrency : currencies.find((c) => c !== cur) ?? '';
  const positive = minor !== null && minor > 0;
  let valid = positive && validDate(date);
  if (mode === 'transfer') valid = valid && tgt !== '';
  if (mode === 'exchange') valid = valid && toMinor !== null && toMinor > 0 && currencies.length >= 2 && toCur !== '';
  if (mode === 'debt') valid = valid && !!debt;

  const prefillDebt = (id?: ID) => {
    const d = id ? state.debt[id] : undefined;
    if (!d) return;
    setDebtId(d.id);
    const next = unpaidSchedule(state, d.id, todayISO())[0]?.amount ?? d.installment;
    setAmount(plainAmount(next, numberFormat.decimal));
  };
  const pickMode = (m: Mode) => {
    if (mode === 'debt' && m !== 'debt') setAmount('');
    setMode(m);
    setStatus('');
    if (m === 'debt') prefillDebt(debt?.id);
  };

  const save = async () => {
    if (!valid || minor === null || inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setStatus('');
    try {
      const noteVal = note.trim() ? { note: note.trim() } : {};
      if (mode === 'expense' || mode === 'income') {
        await engine.record(sid, {
          op: 'put', type: 'tx', key: newId(),
          data: { kind: mode, date, amount: minor, currency: cur, ...(categoryId ? { categoryId } : {}), ...noteVal, enteredBy: session.userId },
        });
      } else if (mode === 'debt' && debt) {
        await engine.record(sid, {
          op: 'put', type: 'tx', key: newId(),
          data: {
            kind: 'expense', date, amount: minor, currency: debt.currency, debtId: debt.id, ...debtRecurringLink(state, debt.id, date),
            ...(categoryId ? { categoryId } : {}), ...noteVal, enteredBy: session.userId,
          },
        });
      } else if (mode === 'transfer') {
        // ids and payload are fixed until both legs are written, so a retry only writes the missing leg
        const pt: PendingTransfer = (pendingTransfer.current ??= {
          src: sid,
          dst: tgt,
          outKey: newId(),
          inKey: newId(),
          outDone: false,
          leg: { transferId: newId(), date, amount: minor, currency: cur, ...noteVal, enteredBy: session.userId },
        });
        try {
          if (!pt.outDone) {
            await engine.record(pt.src, { op: 'put', type: 'transfer', key: pt.outKey, data: { ...pt.leg, direction: 'out', counterpartSpaceId: pt.dst } });
            pt.outDone = true;
          }
          await engine.record(pt.dst, { op: 'put', type: 'transfer', key: pt.inKey, data: { ...pt.leg, direction: 'in', counterpartSpaceId: pt.src } });
        } catch (e) {
          if (pt.outDone) {
            setStatus('partial');
            return;
          }
          pendingTransfer.current = null;
          throw e;
        }
        pendingTransfer.current = null;
      } else if (mode === 'exchange' && toMinor !== null) {
        await engine.record(sid, {
          op: 'put', type: 'exchange', key: newId(),
          data: { date, fromAmount: minor, fromCurrency: cur, toAmount: toMinor, toCurrency: toCur, ...noteVal, enteredBy: session.userId },
        });
      }
      void saveLastSpace(sid);
      setAmount('');
      setToAmount('');
      setNote('');
      setStatus('saved');
    } catch {
      setStatus('failed');
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  const showCats = mode === 'expense' || mode === 'income' || mode === 'debt';
  const nameOf = (id: ID) => spaceName(engine.state(id), id);
  const showSpace = options.length > 1;
  const showTarget = mode === 'transfer' && targets.length > 0;
  return (
    <div class={`txf mode-${mode}`}>
      <div class="txf-modes" role="tablist" aria-label={t('tx.filterType')}>
        {MODES.map((m) => (
          <button key={m.mode} type="button" role="tab" aria-selected={mode === m.mode} class={`txf-mode m-${m.mode}${mode === m.mode ? ' on' : ''}`} onClick={() => pickMode(m.mode)}>
            <span class="txf-mode-icon" aria-hidden="true">
              <Icon name={m.icon} size={18} />
            </span>
            <span class="txf-mode-label">{t(m.label)}</span>
          </button>
        ))}
      </div>

      {showSpace || showTarget ? (
        <div class="txf-pair">
          {showSpace ? (
            <SpacePicker
              value={sid}
              options={options.map((id) => ({ id, name: nameOf(id) }))}
              onChange={(id) => {
                setSpaceId(id);
                setCategoryId('');
                setCurrency('');
                setDebtId('');
                setStatus('');
              }}
            />
          ) : null}
          {showTarget ? <SpacePicker label={t('add.targetSpace')} value={tgt} options={targets.map((id) => ({ id, name: nameOf(id) }))} onChange={setTarget} /> : null}
        </div>
      ) : null}

      {mode === 'exchange' && currencies.length < 2 ? <p class="note">{t('add.needTwoCurrencies')}</p> : null}
      {mode === 'transfer' && targets.length === 0 ? <p class="note">{t('add.noTarget')}</p> : null}
      {mode === 'debt' && openDebts.length === 0 ? <p class="note">{t('add.debt.none')}</p> : null}

      {mode === 'debt' && openDebts.length > 0 ? (
        <div class="field txf-field">
          <label>
            <span>{t('add.debt.choose')}</span>
            <select value={debt?.id} onChange={(e) => prefillDebt(e.currentTarget.value)}>
              {openDebts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      <div class="txf-amount">
        <AmountInput big autofocus label={mode === 'exchange' ? t('add.fromAmount') : t('add.amount')} value={amount} onInput={setAmount} currency={mode === 'debt' ? debt?.currency : cur} format={numberFormat} />
        {mode === 'exchange' && currencies.length > 1 ? (
          <CurrencySelect label={t('add.fromCurrency')} value={cur} options={currencies} onChange={setCurrency} />
        ) : mode !== 'exchange' && mode !== 'debt' && currencies.length > 1 ? (
          <CurrencySelect value={cur} options={currencies} onChange={setCurrency} />
        ) : null}
      </div>

      {mode === 'exchange' ? (
        <>
          <div class="txf-amount">
            <AmountInput label={t('add.toAmount')} value={toAmount} onInput={setToAmount} currency={toCur || undefined} format={numberFormat} />
            {currencies.length > 1 ? <CurrencySelect label={t('add.toCurrency')} value={toCur} options={currencies.filter((c) => c !== cur)} onChange={setToCurrency} /> : null}
          </div>
          {positive && toMinor !== null && toMinor > 0 ? <p class="txf-rate">{t('add.rate', { rate: rateText(minor, toMinor, numberFormat.decimal) })}</p> : null}
        </>
      ) : null}

      {showCats ? <CategoryGrid cats={cats} value={categoryId} onChange={setCategoryId} /> : null}

      <DateNote date={date} onDate={setDate} note={note} onNote={setNote} />

      <div class="txf-foot">
        <div class="txf-status">
          {status === 'saved' ? (
            <p class="txf-ok" role="status">
              {t('add.saved')}
            </p>
          ) : null}
          {status === 'partial' ? (
            <p class="error" role="alert">
              {t('add.partial')}
            </p>
          ) : null}
          {status === 'failed' ? (
            <p class="error" role="alert">
              {t('add.saveFailed')}
            </p>
          ) : null}
        </div>
        <Button class="txf-save" disabled={!valid || busy} onClick={() => void save()}>
          {t('add.save')}
        </Button>
      </div>
    </div>
  );
}

/** What the edit form needs of a listed item. */
export interface EditRow {
  kind: 'expense' | 'income' | 'transfer' | 'exchange';
  id: ID;
  spaceId: ID;
  date: string;
  amount: number;
  categoryId?: ID;
  note?: string;
  counterpartSpaceId?: ID;
  transferId?: ID;
}

/**
 * Edit of an expense or income (patches only the changed fields); transfers and exchanges can only be deleted.
 * Delete needs the in-page confirm; a transfer delete also removes the counterpart leg (idempotent on retry).
 */
export function TxEdit(p: {
  row: EditRow;
  state: SpaceState;
  engine: ScreenEngine;
  decimal: ',' | '.';
  visibleTo: string;
  confirmFirst?: boolean;
  onClose: () => void;
}) {
  const r = p.row;
  const editable = r.kind === 'expense' || r.kind === 'income';
  const cats = Object.values(p.state.category).filter((c) => !c.archived || c.id === r.categoryId);
  const [amount, setAmount] = useState(plainAmount(r.amount, p.decimal));
  const [date, setDate] = useState(r.date);
  const [categoryId, setCategoryId] = useState<ID | ''>(r.categoryId ?? '');
  const [note, setNote] = useState(r.note ?? '');
  const [confirm, setConfirm] = useState(!!p.confirmFirst);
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
  const valid = minor !== null && minor > 0 && validDate(date) && Object.keys(patch).length > 0;

  const save = () =>
    valid
      ? run(async () => {
          await p.engine.record(r.spaceId, { op: 'patch', type: 'tx', key: r.id, data: patch });
        })
      : Promise.resolve();
  // del is idempotent, so a retry after a half-finished transfer delete simply repeats both
  const del = () =>
    run(async () => {
      const type = r.kind === 'transfer' ? 'transfer' : r.kind === 'exchange' ? 'exchange' : 'tx';
      await p.engine.record(r.spaceId, { op: 'del', type, key: r.id });
      if (r.kind === 'transfer' && r.counterpartSpaceId && r.transferId) {
        const other = Object.values(p.engine.state(r.counterpartSpaceId).transfer).find((l) => l.transferId === r.transferId);
        if (other) await p.engine.record(r.counterpartSpaceId, { op: 'del', type: 'transfer', key: other.id });
      }
    });

  return (
    <div class="txf">
      <p class="txf-visible">
        <Icon name="people" size={16} />
        {t('tx.visibleTo', { names: p.visibleTo })}
      </p>
      {editable ? (
        <>
          <div class="txf-amount">
            <AmountInput big label={t('add.amount')} value={amount} onInput={setAmount} />
          </div>
          <CategoryGrid cats={cats} value={categoryId} onChange={setCategoryId} />
          <DateNote date={date} onDate={setDate} note={note} onNote={setNote} />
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
        <div class="txf-confirm" role="group">
          <p>{t('tx.confirmDelete')}</p>
          <div class="txf-actions">
            <Button class="danger" onClick={() => void del()}>
              {t('tx.confirmYes')}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              {t('tx.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div class="txf-foot txf-actions">
          <Button variant="ghost" class="txf-del" onClick={() => setConfirm(true)}>
            {t('tx.delete')}
          </Button>
          <span class="txf-spacer" />
          <Button variant="outline" onClick={p.onClose}>
            {t('tx.cancel')}
          </Button>
          {editable ? (
            <Button disabled={!valid} onClick={() => void save()}>
              {t('tx.save')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
