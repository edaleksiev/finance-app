import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatAmount, parseAmount, type Currency, type Minor, type NumberFormat } from '../../core/money';
import type { Debt, ID, SpaceState } from '../../domain/types';
import { t, tn } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount } from '../components/Amount';
import { parseInt10, useSaver } from '../components/forms';
import { isDate } from '../components/PeriodControl';
import type { ScreenEngine } from '../ctx';
import { deleteDebt, type DeleteDebtMode } from '../deleteDebt';
import { go } from '../router';
import { useBreakpoint } from '../hooks';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';
import { Sheet } from '../kit/Sheet';
import { TxDialog } from './TxForm';

const field = (label: string, input: ComponentChildren) => (
  <div class="field">
    <label>
      <span>{label}</span>
      {input}
    </label>
  </div>
);

/** Transactions linked to the loan (any kind: everything that carries its `debtId`). */
const linkedTx = (state: SpaceState, debtId: ID) => Object.values(state.tx).filter((x) => x.debtId === debtId);
const linkedRec = (state: SpaceState, debtId: ID) =>
  Object.values(state.recurring).filter((r) => r.debtId === debtId).sort((a, b) => a.name.localeCompare(b.name));

/**
 * Edit form of a loan: the create form's fields and rules. Only the changed fields are written (`patch`); clearing the
 * note needs a `put` of the whole loan, because a patch cannot remove a field. Payments are never touched. The currency
 * can change only while nothing (payment or recurring item) is linked: those carry the loan's currency.
 */
function EditForm(p: { engine: ScreenEngine; spaceId: ID; state: SpaceState; debt: Debt; numberFormat: NumberFormat; onDone: () => void; onBusy: (b: boolean) => void }) {
  const { debt, state, numberFormat } = p;
  const dec = numberFormat.decimal;
  const saver = useSaver();
  const currencies = state.meta?.currencies ?? [];
  const [name, setName] = useState(debt.name);
  const [currency, setCurrency] = useState<Currency>(debt.currency);
  const [total, setTotal] = useState(plainAmount(debt.total, dec));
  const [installment, setInstallment] = useState(plainAmount(debt.installment, dec));
  const [count, setCount] = useState(String(debt.count));
  const [firstDue, setFirstDue] = useState(debt.firstDue);
  const [dueDay, setDueDay] = useState(String(debt.dueDay));
  const [note, setNote] = useState(debt.note ?? '');
  const [tried, setTried] = useState(false);
  const onBusy = p.onBusy;
  useEffect(() => onBusy(saver.busy), [saver.busy, onBusy]);

  const paid = linkedTx(state, debt.id).length;
  const hasRec = linkedRec(state, debt.id).length > 0;
  const curEditable = paid === 0 && !hasRec;
  const curOptions = currencies.includes(debt.currency) ? currencies : [debt.currency, ...currencies];
  const totalM = parseAmount(total);
  const instM = parseAmount(installment);
  const countN = parseInt10(count);
  const dayN = parseInt10(dueDay);
  const valid =
    name.trim() !== '' && currency !== '' && totalM !== null && totalM > 0 && instM !== null && instM > 0 && countN !== null && countN >= 1 &&
    isDate(firstDue) && dayN !== null && dayN >= 1 && dayN <= 31;

  const save = async () => {
    setTried(true);
    if (!valid) return;
    const next: Omit<Debt, 'id'> = {
      name: name.trim(), currency: curEditable ? currency : debt.currency, total: totalM!, installment: instM!, count: countN!, firstDue, dueDay: dayN!,
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    const changed: Record<string, unknown> = {};
    for (const k of ['name', 'currency', 'total', 'installment', 'count', 'firstDue', 'dueDay', 'note'] as const) {
      if (next[k] !== undefined && next[k] !== debt[k]) changed[k] = next[k];
    }
    const noteRemoved = debt.note !== undefined && next.note === undefined;
    if (!noteRemoved && Object.keys(changed).length === 0) return p.onDone();
    const { id: _id, note: _n, ...keep } = debt;
    const ev = noteRemoved
      ? { op: 'put' as const, type: 'debt' as const, key: debt.id, data: { ...keep, ...next } }
      : { op: 'patch' as const, type: 'debt' as const, key: debt.id, data: changed };
    if (await saver.run(() => p.engine.record(p.spaceId, ev).then(() => undefined))) p.onDone();
  };

  const num = (v: string, set: (s: string) => void) => <input type="text" inputMode="numeric" value={v} autoComplete="off" onInput={(e) => set(e.currentTarget.value)} />;
  const cur = curEditable ? currency : debt.currency;
  return (
    <div class="dle">
      <div class="mg-fields">
        {field(t('debt.name'), <input type="text" value={name} autoComplete="off" data-autofocus onInput={(e) => setName(e.currentTarget.value)} />)}
        {curEditable && curOptions.length > 1 ? <CurrencySelect label={t('debt.currency')} value={currency} options={curOptions} onChange={setCurrency} /> : null}
        <AmountInput label={t('debt.total')} value={total} onInput={setTotal} currency={cur} format={numberFormat} />
        <AmountInput label={t('debt.installment')} value={installment} onInput={setInstallment} currency={cur} format={numberFormat} />
        {field(t('debt.count'), num(count, setCount))}
        {field(t('debt.firstDue'), <input type="date" min="2000-01-01" max="2100-12-31" value={firstDue} onInput={(e) => setFirstDue(e.currentTarget.value)} />)}
        {field(t('debt.dueDay'), num(dueDay, setDueDay))}
        {field(t('debt.note'), <input type="text" value={note} autoComplete="off" onInput={(e) => setNote(e.currentTarget.value)} />)}
      </div>
      {!curEditable ? <p class="dle-hint">{t('debt.edit.currencyFixed', { currency: debt.currency })}</p> : null}
      {hasRec ? <p class="dle-hint">{t('debt.edit.recurringHint')}</p> : null}
      {countN !== null && countN >= 1 && countN < paid ? <p class="dlp-warn" role="status">{t('debt.edit.countBelow', { n: paid })}</p> : null}
      {tried && !valid ? <p class="error" role="alert">{t('debt.invalid')}</p> : null}
      {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}
      <div class="mg-actions">
        <Button disabled={saver.busy} onClick={() => void save()}>{t('debt.edit.save')}</Button>
        <Button variant="outline" disabled={saver.busy} onClick={p.onDone}>{t('common.cancel')}</Button>
      </div>
    </div>
  );
}

/** The edit form in a dialog; not dismissible (Esc, backdrop, close button) while a save is running. */
export function DebtEditDialog(p: { open: boolean; onClose: () => void; engine: ScreenEngine; spaceId: ID; state: SpaceState; debt: Debt; numberFormat: NumberFormat }) {
  const [busy, setBusy] = useState(false);
  const close = () => {
    if (!busy) p.onClose();
  };
  return (
    <TxDialog open={p.open} title={t('debt.edit.title')} onClose={close} dismissible={!busy}>
      {p.open ? <EditForm engine={p.engine} spaceId={p.spaceId} state={p.state} debt={p.debt} numberFormat={p.numberFormat} onDone={p.onClose} onBusy={setBusy} /> : null}
    </TxDialog>
  );
}

/**
 * Delete dialog of a loan: what is linked (payments with per-currency totals, recurring items), keep or delete the
 * payments, the loan's name typed as confirmation, a backup hint, and progress. Not dismissible while running; on a
 * failure it stops and "Try again" continues from the current state. On success it goes back to the loans list.
 */
export function DebtDeleteDialog(p: { open: boolean; onClose: () => void; engine: ScreenEngine; spaceId: ID; state: SpaceState; debt: Debt; numberFormat: NumberFormat; listHref: string }) {
  const bp = useBreakpoint();
  const Box = bp === 'phone' ? Sheet : Modal;
  const [mode, setMode] = useState<DeleteDebtMode>('keep');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [failed, setFailed] = useState<{ done: number; total: number } | null>(null);
  const { debt, state } = p;

  // a snapshot while open: the list does not change under the reader; after a failure it shows what is left
  const pays = linkedTx(state, debt.id);
  const recs = linkedRec(state, debt.id);
  const totals = new Map<Currency, Minor>();
  for (const x of pays) totals.set(x.currency, (totals.get(x.currency) ?? 0) + x.amount);
  const sums = [...totals].sort(([a], [b]) => (a === debt.currency ? -1 : b === debt.currency ? 1 : a.localeCompare(b)));
  const nameOk = typed.trim() === debt.name.trim();
  // after a failure the choice stays: the retry continues the same kind of run
  const locked = !!busy || !!failed;

  const close = () => {
    if (busy) return;
    setTyped(''); setMode('keep'); setFailed(null);
    p.onClose();
  };
  const run = async () => {
    if (busy || !nameOk) return;
    setFailed(null);
    setBusy({ done: 0, total: 0 });
    let r: Awaited<ReturnType<typeof deleteDebt>>;
    try {
      r = await deleteDebt(p.engine, p.spaceId, debt.id, mode, (done, total) => setBusy({ done, total }));
    } catch {
      r = { done: 0, total: 0, failedAt: 0 };
    }
    setBusy(null);
    if (r.failedAt === null) go(p.listHref.replace(/^#/, ''));
    else setFailed({ done: r.done, total: r.total });
  };
  // the first progress tick comes after the first write: show the planned total from the start
  const shownBusy = busy && busy.total === 0 ? { done: 0, total: pays.length + recs.length + 1 } : busy;

  return (
    <Box open={p.open} title={t('debt.del.title')} onClose={close} dismissible={!busy} class="dld-box">
      <div class="dld">
        <p class="dld-n">{tn('debt.del.count', pays.length)}</p>
        {sums.length > 0 ? (
          <div>
            <p class="dld-label">{t('debt.del.totals')}</p>
            <ul class="dld-list">
              {sums.map(([c, v]) => (
                <li key={c}>{formatAmount(v, c, p.numberFormat)}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {recs.length > 0 ? (
          <div>
            <p class="dld-label">{t('debt.del.recurring')}</p>
            <ul class="dld-list">
              {recs.map((r) => (
                <li key={r.id}>{r.name}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <fieldset class="mg-fieldset dld-modes">
          <legend class="dld-label">{t('debt.del.paymentsLegend')}</legend>
          <label class="mg-check">
            <input type="radio" name="dld-mode" checked={mode === 'keep'} disabled={locked} onChange={() => setMode('keep')} /> <span>{t('debt.del.keep')}</span>
          </label>
          <label class="mg-check">
            <input type="radio" name="dld-mode" checked={mode === 'delete'} disabled={locked} onChange={() => setMode('delete')} /> <span>{t('debt.del.deleteToo')}</span>
          </label>
        </fieldset>
        {field(
          t('debt.del.typeName', { name: debt.name }),
          <input type="text" value={typed} autoComplete="off" disabled={!!busy} onInput={(e) => setTyped(e.currentTarget.value)} />,
        )}
        {busy ? null : (
          <a class="txp-del-backup" href="#/settings">
            {t('debt.del.backup')}
          </a>
        )}
        {shownBusy ? (
          <p role="status" class="note">
            {t('debt.del.progress', { done: shownBusy.done, n: shownBusy.total })}
          </p>
        ) : null}
        {failed && !busy ? (
          <p class="error" role="alert">
            {t('debt.del.failed', { done: failed.done, n: failed.total })}
          </p>
        ) : null}
        <div class="txf-actions">
          <span class="txf-spacer" />
          <Button variant="outline" disabled={!!busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button class="danger" disabled={!!busy || !nameOk} onClick={() => void run()}>
            {failed ? t('debt.del.retry') : t('debt.del.confirm')}
          </Button>
        </div>
      </div>
    </Box>
  );
}
