import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount, parseAmount, type Currency } from '../../core/money';
import { periodOf, todayISO } from '../../core/period';
import { backfillPayments, debtProgress, scheduleDates } from '../../domain/debts';
import type { Debt, ID, SpaceState } from '../../domain/types';
import { debtRecurringLink, unlinkedRecord } from '../../domain/debtLink';
import { DebtLinkPicker } from './DebtLinkPicker';
import { DebtDeleteDialog, DebtEditDialog } from './DebtEdit';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount } from '../components/Amount';
import { parseInt10, useSaver, validDate } from '../components/forms';
import { Progress } from '../components/Progress';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { fmtDate } from '../format';
import { Icon } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Empty } from '../kit/Empty';
import { StatCard } from '../kit/StatCard';
import { Table } from '../kit/Table';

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
  const field = (label: string, input: ComponentChildren, hint?: string) => (
    <div class="field">
      <label>
        <span>{label}</span>
        {input}
      </label>
      {hint ? <small>{hint}</small> : null}
    </div>
  );
  return (
    <div class="dash mg mg-debts">
      <div class="dash-head">
        <div>
          <h2 class="dash-title">{t('debt.title')}</h2>
          <p class="dash-period">{spaceName(state, p.spaceId)}</p>
        </div>
        <div class="dash-head-actions">
          <a class="k-btn outline" href="#/dashboard">{t('common.backDash')}</a>
        </div>
      </div>
      {debts.length === 0 ? (
        <Card>
          <Empty icon="loans" text={t('debt.none')} />
        </Card>
      ) : (
        <ul class="mg-grid debt-grid">
          {debts.map((d) => {
            const pr = debtProgress(state, d.id, today);
            const pct = d.total > 0 ? Math.min(100, Math.round((pr.paidAmount / d.total) * 100)) : 0;
            return (
              <li key={d.id} class={`k-card debt-card${d.closed ? ' closed' : ''}`} data-testid={`debt-${d.id}`}>
                <a class="debt-card-head" href={`${p.base}/debts?id=${enc(d.id)}`}>
                  <span class="mg-icon tone-gold"><Icon name="loans" /></span>
                  <span class="debt-card-title">
                    <strong>{d.name}</strong>
                    <span class="debt-card-badges">
                      {d.closed ? <Badge tone="muted">{t('debt.closedTag')}</Badge> : null}
                      {pr.overdueCount > 0 && !d.closed ? <Badge tone="coral">{t('debt.overdue', { n: pr.overdueCount })}</Badge> : null}
                    </span>
                  </span>
                  <Icon name="chevronRight" />
                </a>
                <div class="debt-card-amount">{t('debt.remaining', { amount: fmt(pr.remainingAmount, d.currency) })}</div>
                <Progress label={d.name} value={pr.paidAmount} max={d.total} />
                <div class="debt-card-paid">
                  <span>{t('debt.paidOf', { paid: pr.paidCount, count: d.count, left: pr.remainingCount })}</span>
                  <span class="debt-pct">{pct}%</span>
                </div>
                <div class="debt-card-meta">
                  {pr.nextDue ? <span>{t('debt.nextDue', { date: pr.nextDue })}</span> : null}
                  {pr.estimatedEnd ? <span>{t('debt.estEnd', { date: pr.estimatedEnd })}</span> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Card title={t('debt.new')} class="mg-form-card">
        <div class="mg-fields">
          {field(t('debt.name'), <input type="text" value={name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />)}
          {currencies.length > 1 ? <CurrencySelect label={t('debt.currency')} value={cur} options={currencies} onChange={setCurrency} /> : null}
          <AmountInput label={t('debt.total')} value={total} onInput={setTotal} currency={cur || undefined} format={numberFormat} />
          <AmountInput label={t('debt.installment')} value={installment} onInput={setInstallment} currency={cur || undefined} format={numberFormat} />
          {field(t('debt.count'), <input type="text" inputMode="numeric" value={count} autoComplete="off" onInput={(e) => setCount(e.currentTarget.value)} />)}
          {field(t('debt.firstDue'), <input type="date" value={firstDue} onInput={(e) => setFirstDue(e.currentTarget.value)} />)}
          {field(t('debt.dueDay'), <input type="text" inputMode="numeric" value={dueDay} autoComplete="off" onInput={(e) => setDueDay(e.currentTarget.value)} />)}
          {field(t('debt.alreadyPaid'), <input type="text" inputMode="numeric" value={paidN} autoComplete="off" onInput={(e) => setPaidN(e.currentTarget.value)} />, t('debt.alreadyPaidHint'))}
          {field(t('debt.note'), <input type="text" value={note} autoComplete="off" onInput={(e) => setNote(e.currentTarget.value)} />)}
        </div>
        <label class="mg-check">
          <input type="checkbox" checked={addRec} onChange={(e) => setAddRec(e.currentTarget.checked)} /> <span>{t('debt.addRecurring')}</span>
        </label>
        {tried && !valid ? <p class="error" role="alert">{t('debt.invalid')}</p> : null}
        {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}
        <div class="mg-actions">
          <Button disabled={saver.busy} onClick={() => void create()}>
            <Icon name="plus" />
            {t('debt.create')}
          </Button>
        </div>
      </Card>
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
  const [unlinkId, setUnlinkId] = useState<ID>('');
  const [linkOpen, setLinkOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [tried, setTried] = useState(false);
  const fmt = (v: number, c: string) => formatAmount(v, c, numberFormat);
  if (!debt)
    return (
      <div class="dash mg">
        <Card>
          <Empty icon="loans" text={t('debt.notFound')} />
          <div class="mg-actions center">
            <a class="k-btn outline" href={`${p.base}/debts`}>{t('debt.allDebts')}</a>
          </div>
        </Card>
      </div>
    );
  const pr = debtProgress(state, debt.id, today);
  const minor = parseAmount(amount);
  const valid = validDate(date) && minor !== null && minor > 0;

  /** Active, still-unpaid recurring item of this debt for the payment's period, if any. */
  const linkFor = (d: string) => debtRecurringLink(state, debt.id, d);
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
  // a put of the whole record without debtId: a patch cannot remove a field
  const unlink = async (id: ID) => {
    const tx = state.tx[id];
    if (!tx) return;
    if (await saver.run(() => engine.record(p.spaceId, { op: 'put', type: 'tx', key: id, data: unlinkedRecord(state, tx, debt.id) }).then(() => undefined))) setUnlinkId('');
  };
  // a patch can set `closed: false`: reopening needs no put
  const setClosed = (closed: boolean) => saver.run(() => engine.record(p.spaceId, { op: 'patch', type: 'debt', key: debt.id, data: { closed } }).then(() => undefined));

  const pct = debt.total > 0 ? Math.min(100, Math.round((pr.paidAmount / debt.total) * 100)) : 0;
  return (
    <div class="dash mg mg-debt">
      <div class="dash-head">
        <div>
          <h2 class="dash-title">{debt.name}</h2>
          <p class="dash-period">
            {spaceName(state, p.spaceId)}
            {debt.closed ? <Badge tone="muted">{t('debt.closedTag')}</Badge> : null}
            {pr.overdueCount > 0 && !debt.closed ? <Badge tone="coral">{t('debt.overdue', { n: pr.overdueCount })}</Badge> : null}
          </p>
        </div>
        <div class="dash-head-actions">
          <a class="k-btn outline" href={`${p.base}/debts`}>
            <Icon name="chevronLeft" />
            {t('debt.allDebts')}
          </a>
          <Button variant="outline" onClick={() => setEditOpen(true)}>{t('debt.edit.open')}</Button>
          {!debt.closed ? (
            <Button variant="outline" disabled={saver.busy} onClick={() => void setClosed(true)}>{t('debt.close')}</Button>
          ) : (
            <Button variant="outline" disabled={saver.busy} onClick={() => void setClosed(false)}>{t('debt.reopen')}</Button>
          )}
          <Button variant="outline" class="mg-danger-outline" onClick={() => setDelOpen(true)}>{t('debt.del.open')}</Button>
        </div>
      </div>

      <Card class="debt-progress">
        <div class="debt-card-paid big">
          <span>{t('debt.paidOf', { paid: pr.paidCount, count: debt.count, left: pr.remainingCount })}</span>
          <span class="debt-pct">{pct}%</span>
        </div>
        <Progress label={debt.name} value={pr.paidAmount} max={debt.total} />
        {debt.note ? <p class="debt-note">{debt.note}</p> : null}
      </Card>

      <div class="dash-stats mg-stats">
        <div><StatCard icon="loans" tone="coral" label={t('debt.stat.remaining')} value={fmt(pr.remainingAmount, debt.currency)} /></div>
        <div><StatCard icon="income" tone="green" label={t('debt.stat.paid')} value={fmt(pr.paidAmount, debt.currency)} /></div>
        <div><StatCard icon="calendar" tone="blue" label={t('debt.stat.nextDue')} value={pr.nextDue ? fmtDate(pr.nextDue, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} /></div>
        <div><StatCard icon="reports" tone="purple" label={t('debt.stat.estEnd')} value={pr.estimatedEnd ? fmtDate(pr.estimatedEnd, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} /></div>
      </div>

      {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}

      <div class="dash-row mg-split">
        <Card title={t('debt.history')} subtitle={t('debt.installmentLine', { amount: fmt(debt.installment, debt.currency), count: debt.count })} class="mg-table">
          <Table
            class="mg-pay-table"
            empty={t('debt.noPayments')}
            columns={[
              { key: 'date', header: t('debt.payDate') },
              { key: 'amount', header: t('debt.payAmount'), align: 'right' },
              { key: 'act', header: t('common.actions'), align: 'right', class: 'mg-act' },
            ]}
            rowProps={(i) => ({ key: pr.payments[i].id, testId: `pay-${pr.payments[i].id}` })}
            rows={pr.payments.map((tx) => ({
              date: tx.date,
              amount: <span class="mg-amt">{fmt(tx.amount, tx.currency)}</span>,
              act:
                confirmId === tx.id ? (
                  <span role="group" class="mg-confirm">
                    <small>{t('common.confirmDelete')}</small>
                    <Button class="danger sm" disabled={saver.busy} onClick={() => void delPayment(tx.id)}>{t('common.confirmYes')}</Button>
                    <Button variant="outline" class="sm" onClick={() => setConfirmId('')}>{t('common.cancel')}</Button>
                  </span>
                ) : unlinkId === tx.id ? (
                  <span role="group" class="mg-confirm">
                    <small>{t('debt.unlinkConfirm')}</small>
                    <Button class="sm" disabled={saver.busy} onClick={() => void unlink(tx.id)}>{t('debt.unlinkYes')}</Button>
                    <Button variant="outline" class="sm" onClick={() => setUnlinkId('')}>{t('common.cancel')}</Button>
                  </span>
                ) : (
                  <>
                    <Button variant="ghost" class="sm" onClick={() => { setConfirmId(''); setUnlinkId(tx.id); }}>{t('debt.unlink')}</Button>
                    <Button variant="ghost" class="sm mg-del" onClick={() => { setUnlinkId(''); setConfirmId(tx.id); }}>{t('common.delete')}</Button>
                  </>
                ),
            }))}
          />
          <div class="mg-actions">
            <Button variant="outline" onClick={() => setLinkOpen(true)}>
              <Icon name="plus" />
              {t('debt.link.open')}
            </Button>
          </div>
        </Card>

        <Card title={t('debt.addPast')} class="mg-form-card">
          <div class="mg-fields one">
            <div class="field">
              <label>
                <span>{t('debt.payDate')}</span>
                <input type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
              </label>
            </div>
            <AmountInput label={t('debt.payAmount')} value={amount} onInput={setAmount} currency={debt.currency} format={numberFormat} />
          </div>
          {tried && !valid ? <p class="error" role="alert">{t('debt.invalid')}</p> : null}
          <div class="mg-actions">
            <Button disabled={saver.busy} onClick={() => void addPayment()}>{t('debt.addPayment')}</Button>
          </div>
        </Card>
      </div>
      <DebtLinkPicker open={linkOpen} onClose={() => setLinkOpen(false)} engine={engine} spaceId={p.spaceId} state={state} debt={debt} numberFormat={numberFormat} />
      <DebtEditDialog open={editOpen} onClose={() => setEditOpen(false)} engine={engine} spaceId={p.spaceId} state={state} debt={debt} numberFormat={numberFormat} />
      <DebtDeleteDialog open={delOpen} onClose={() => setDelOpen(false)} engine={engine} spaceId={p.spaceId} state={state} debt={debt} numberFormat={numberFormat} listHref={`${p.base}/debts`} />
    </div>
  );
}
