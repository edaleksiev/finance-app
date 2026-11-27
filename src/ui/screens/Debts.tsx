import { useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount, parseAmount, type Currency } from '../../core/money';
import { periodOf, todayISO } from '../../core/period';
import { backfillPayments, debtProgress, scheduleDates } from '../../domain/debts';
import type { Debt, ID, SpaceState } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount } from '../components/Amount';
import { parseInt10, useSaver, validDate } from '../components/forms';
import { Progress } from '../components/Progress';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';

const enc = encodeURIComponent;
const LOAN_NAMES = ['Loans & Installments', 'Kredi & Taksit'];

type Planned = { type: 'debt' | 'recurring' | 'tx'; key: ID; data: Record<string, unknown> };

export function Debts(p: ScreenCtx & { spaceId: ID; debtId?: ID }) {
  const ctx = useCtx(p);
  const state = ctx?.engine.state(p.spaceId);
  if (!ctx || !state) return null;
  const base = `#/s/${enc(p.spaceId)}`;
  if (p.debtId) return <DebtDetail ctx={ctx} spaceId={p.spaceId} state={state} debtId={p.debtId} base={base} />;
  return <DebtList ctx={ctx} spaceId={p.spaceId} state={state} base={base} />;
}

type C = NonNullable<ReturnType<typeof useCtx>>;

function DebtList(p: { ctx: C; spaceId: ID; state: SpaceState; base: string }) {
  const { engine, session, numberFormat } = p.ctx;
  const { state } = p;
  const startDay = state.meta?.periodStartDay ?? 1;
  const currencies = state.meta?.currencies ?? [];
  const today = todayISO();
  const fmt = (v: number, c: string) => formatAmount(v, c, numberFormat);
  const saver = useSaver();
  const plan = useRef<{ sig: string; steps: Planned[]; done: number } | null>(null);

  const [name, setName] = useState('');
  const [currency, setCurrency] = useState<Currency>('');
  const [total, setTotal] = useState('');
  const [installment, setInstallment] = useState('');
  const [count, setCount] = useState('');
  const [firstDue, setFirstDue] = useState(today);
  const [dueDayIn, setDueDay] = useState<string | null>(null); // null = follow the first due date
  const dueDay = dueDayIn ?? (validDate(firstDue) ? String(Number(firstDue.slice(8))) : '');
  const [note, setNote] = useState('');
  const [paidN, setPaidN] = useState('');
  const [addRec, setAddRec] = useState(true);
  const [tried, setTried] = useState(false);

  const cur = currency && currencies.includes(currency) ? currency : state.meta?.baseCurrency ?? currencies[0] ?? '';
  const totalM = parseAmount(total);
  const instM = parseAmount(installment);
  const countN = parseInt10(count);
  const dayN = parseInt10(dueDay);
  const paidCount = paidN.trim() === '' ? 0 : parseInt10(paidN);
  const valid =
    name.trim() !== '' && cur !== '' && totalM !== null && totalM > 0 && instM !== null && instM > 0 && countN !== null && countN >= 1 &&
    validDate(firstDue) && dayN !== null && dayN >= 1 && dayN <= 31 && paidCount !== null && paidCount <= (countN ?? 0);

  const build = (): Planned[] => {
    const debt: Debt = {
      id: newId(), name: name.trim(), currency: cur, total: totalM!, installment: instM!, count: countN!, firstDue, dueDay: dayN!,
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    const { id, ...debtData } = debt;
    const steps: Planned[] = [{ type: 'debt', key: id, data: debtData }];
    let recId: ID | undefined;
    if (addRec) {
      const dates = scheduleDates(debt);
      const loanCat = Object.values(state.category).find((c) => !c.archived && LOAN_NAMES.includes(c.name));
      recId = newId();
      steps.push({
        type: 'recurring',
        key: recId,
        data: {
          name: debt.name, kind: 'expense', amount: debt.installment, currency: debt.currency, dayOfMonth: dayN!,
          fromPeriod: periodOf(firstDue, startDay).key, toPeriod: periodOf(dates[dates.length - 1], startDay).key, debtId: id,
          ...(loanCat ? { categoryId: loanCat.id } : {}),
        },
      });
    }
    for (const tx of backfillPayments(debt, paidCount ?? 0, session.userId, t('debt.backfillNote'))) {
      steps.push({
        type: 'tx',
        key: newId(),
        data: { ...tx, ...(recId ? { recurringId: recId, recurringPeriod: periodOf(tx.date, startDay).key } : {}) },
      });
    }
    return steps;
  };

  const create = async () => {
    setTried(true);
    if (!valid) return;
    const sig = JSON.stringify([name, cur, total, installment, count, firstDue, dueDay, note, paidN, addRec]);
    // ids stay fixed across retries, and only the steps not yet written are repeated
    if (!plan.current || plan.current.sig !== sig) plan.current = { sig, steps: build(), done: 0 };
    const pl = plan.current;
    const ok = await saver.run(async () => {
      while (pl.done < pl.steps.length) {
        const s = pl.steps[pl.done];
        await engine.record(p.spaceId, { op: 'put', type: s.type, key: s.key, data: s.data });
        pl.done++;
      }
    });
    if (ok) {
      plan.current = null;
      setName(''); setTotal(''); setInstallment(''); setCount(''); setNote(''); setPaidN(''); setTried(false);
    }
  };

  const debts = Object.values(state.debt).sort((a, b) => Number(!!a.closed) - Number(!!b.closed) || a.name.localeCompare(b.name));
  return (
    <div class="card">
      <h2 class="page-title">{t('debt.title')}</h2>
      <p><a href={p.base}>{t('common.backDash')}</a></p>
      <p class="note">{spaceName(state, p.spaceId)}</p>
      {debts.length === 0 ? <p class="note">{t('debt.none')}</p> : null}
      <ul class="list">
        {debts.map((d) => {
          const pr = debtProgress(state, d.id, today);
          return (
            <li key={d.id} data-testid={`debt-${d.id}`}>
              <a href={`${p.base}/debts?id=${enc(d.id)}`}>
                <strong>{d.name}</strong> {d.closed ? <small>({t('debt.closedTag')})</small> : null}
                {pr.overdueCount > 0 && !d.closed ? <span class="badge">{t('debt.overdue', { n: pr.overdueCount })}</span> : null}
              </a>
              <Progress label={d.name} value={pr.paidAmount} max={d.total} />
              <small>{t('debt.paidOf', { paid: pr.paidCount, count: d.count, left: pr.remainingCount })}</small>
              <br />
              <small>{t('debt.remaining', { amount: fmt(pr.remainingAmount, d.currency) })}</small>
              {pr.nextDue ? <><br /><small>{t('debt.nextDue', { date: pr.nextDue })}</small></> : null}
              {pr.estimatedEnd ? <><br /><small>{t('debt.estEnd', { date: pr.estimatedEnd })}</small></> : null}
            </li>
          );
        })}
      </ul>

      <section class="section">
        <h2>{t('debt.new')}</h2>
        <div class="field">
          <label>
            <span>{t('debt.name')}</span>
            <input type="text" value={name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
          </label>
        </div>
        {currencies.length > 1 ? <CurrencySelect label={t('debt.currency')} value={cur} options={currencies} onChange={setCurrency} /> : null}
        <AmountInput label={t('debt.total')} value={total} onInput={setTotal} currency={cur || undefined} format={numberFormat} />
        <AmountInput label={t('debt.installment')} value={installment} onInput={setInstallment} currency={cur || undefined} format={numberFormat} />
        <div class="field">
          <label>
            <span>{t('debt.count')}</span>
            <input type="text" inputMode="numeric" value={count} autoComplete="off" onInput={(e) => setCount(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('debt.firstDue')}</span>
            <input type="date" value={firstDue} onInput={(e) => setFirstDue(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('debt.dueDay')}</span>
            <input type="text" inputMode="numeric" value={dueDay} autoComplete="off" onInput={(e) => setDueDay(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('debt.alreadyPaid')}</span>
            <input type="text" inputMode="numeric" value={paidN} autoComplete="off" onInput={(e) => setPaidN(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('debt.note')}</span>
            <input type="text" value={note} autoComplete="off" onInput={(e) => setNote(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <input type="checkbox" checked={addRec} onChange={(e) => setAddRec(e.currentTarget.checked)} /> <span>{t('debt.addRecurring')}</span>
          </label>
        </div>
        {tried && !valid ? <p class="error" role="alert">{t('debt.invalid')}</p> : null}
        {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}
        <button type="button" disabled={saver.busy} onClick={() => void create()}>
          {t('debt.create')}
        </button>
      </section>
    </div>
  );
}

function DebtDetail(p: { ctx: C; spaceId: ID; state: SpaceState; debtId: ID; base: string }) {
  const { engine, session, numberFormat } = p.ctx;
  const { state } = p;
  const debt = state.debt[p.debtId];
  const today = todayISO();
  const saver = useSaver();
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState(debt ? plainAmount(debt.installment, numberFormat.decimal) : '');
  const [confirmId, setConfirmId] = useState<ID>('');
  const [tried, setTried] = useState(false);
  const fmt = (v: number, c: string) => formatAmount(v, c, numberFormat);
  if (!debt)
    return (
      <div class="card">
        <p class="note">{t('debt.notFound')}</p>
        <a href={`${p.base}/debts`}>{t('debt.allDebts')}</a>
      </div>
    );
  const pr = debtProgress(state, debt.id, today);
  const minor = parseAmount(amount);
  const valid = validDate(date) && minor !== null && minor > 0;

  const startDay = state.meta?.periodStartDay ?? 1;
  /** Active, still-unpaid recurring item of this debt for the payment's period, if any. */
  const linkFor = (d: string) => {
    const key = periodOf(d, startDay).key;
    const rec = Object.values(state.recurring).find(
      (r) => r.debtId === debt.id && r.fromPeriod <= key && (r.toPeriod === undefined || r.toPeriod >= key),
    );
    if (!rec || Object.values(state.tx).some((x) => x.recurringId === rec.id && x.recurringPeriod === key)) return {};
    return { recurringId: rec.id, recurringPeriod: key };
  };
  const addPayment = async () => {
    setTried(true);
    if (!valid) return;
    if (await saver.run(() => engine.record(p.spaceId, {
      op: 'put', type: 'tx', key: newId(),
      data: { kind: 'expense', date, amount: minor!, currency: debt.currency, debtId: debt.id, ...linkFor(date), enteredBy: session.userId },
    }).then(() => undefined))) setTried(false);
  };
  const delPayment = async (id: ID) => {
    if (await saver.run(() => engine.record(p.spaceId, { op: 'del', type: 'tx', key: id }).then(() => undefined))) setConfirmId('');
  };
  const close = () => saver.run(() => engine.record(p.spaceId, { op: 'patch', type: 'debt', key: debt.id, data: { closed: true } }).then(() => undefined));

  return (
    <div class="card">
      <h2 class="page-title">{debt.name}</h2>
      <p><a href={`${p.base}/debts`}>{t('debt.allDebts')}</a></p>
      {debt.closed ? <p class="note">({t('debt.closedTag')})</p> : null}
      <Progress label={debt.name} value={pr.paidAmount} max={debt.total} />
      <p>{t('debt.paidOf', { paid: pr.paidCount, count: debt.count, left: pr.remainingCount })}</p>
      <p>{t('debt.remaining', { amount: fmt(pr.remainingAmount, debt.currency) })}</p>
      {pr.nextDue ? <p>{t('debt.nextDue', { date: pr.nextDue })}</p> : null}
      {pr.estimatedEnd ? <p>{t('debt.estEnd', { date: pr.estimatedEnd })}</p> : null}
      {pr.overdueCount > 0 && !debt.closed ? <p><span class="badge">{t('debt.overdue', { n: pr.overdueCount })}</span></p> : null}
      {debt.note ? <p class="note">{debt.note}</p> : null}

      {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}

      <section class="section">
        <h2>{t('debt.history')}</h2>
        {pr.payments.length === 0 ? <p class="note">{t('debt.noPayments')}</p> : null}
        <ul class="list">
          {pr.payments.map((tx) => (
            <li key={tx.id} class="spread" data-testid={`pay-${tx.id}`}>
              <span>{tx.date} · {fmt(tx.amount, tx.currency)}</span>
              {confirmId === tx.id ? (
                <span role="group">
                  <small>{t('common.confirmDelete')}</small>
                  <button type="button" disabled={saver.busy} onClick={() => void delPayment(tx.id)}>{t('common.confirmYes')}</button>
                  <button type="button" class="secondary" onClick={() => setConfirmId('')}>{t('common.cancel')}</button>
                </span>
              ) : (
                <button type="button" class="secondary" onClick={() => setConfirmId(tx.id)}>{t('common.delete')}</button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section class="section">
        <h2>{t('debt.addPast')}</h2>
        <div class="field">
          <label>
            <span>{t('debt.payDate')}</span>
            <input type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
          </label>
        </div>
        <AmountInput label={t('debt.payAmount')} value={amount} onInput={setAmount} currency={debt.currency} format={numberFormat} />
        {tried && !valid ? <p class="error" role="alert">{t('debt.invalid')}</p> : null}
        <button type="button" disabled={saver.busy} onClick={() => void addPayment()}>{t('debt.addPayment')}</button>
      </section>

      {!debt.closed ? (
        <button type="button" class="secondary" disabled={saver.busy} onClick={() => void close()}>{t('debt.close')}</button>
      ) : null}
    </div>
  );
}
