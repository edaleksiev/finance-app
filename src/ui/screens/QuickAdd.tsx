import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { parseAmount, type Currency } from '../../core/money';
import { todayISO } from '../../core/period';
import { unpaidSchedule } from '../../domain/debts';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount, rateText } from '../components/Amount';
import { loadLastSpace, saveLastSpace, SpacePicker } from '../components/SpacePicker';
import { spaceName, useCtx, userSpaceIds, type ScreenCtx } from '../ctx';

const validDate = (d: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;

interface PendingTransfer {
  src: ID;
  dst: ID;
  outKey: ID;
  inKey: ID;
  leg: Record<string, unknown>;
  outDone: boolean;
}

type Mode = 'expense' | 'income' | 'transfer' | 'exchange' | 'debt';
const MODES: Mode[] = ['expense', 'income', 'transfer', 'exchange', 'debt'];
const LABEL = {
  expense: 'add.expense',
  income: 'add.income',
  transfer: 'add.transfer',
  exchange: 'add.exchange',
  debt: 'add.debt',
} as const;

export function QuickAdd(p: ScreenCtx & { spaceId?: ID }) {
  const ctx = useCtx(p);
  const [spaceId, setSpaceId] = useState<ID | undefined>(p.spaceId);
  const [mode, setMode] = useState<Mode>('expense');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<Currency>('');
  const [categoryId, setCategoryId] = useState<ID | ''>('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(todayISO());
  const [target, setTarget] = useState<ID>('');
  const [toAmount, setToAmount] = useState('');
  const [toCurrency, setToCurrency] = useState<Currency>('');
  const [debtId, setDebtId] = useState<ID>('');
  const [status, setStatus] = useState<'' | 'saved' | 'failed' | 'partial'>('');
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const pendingTransfer = useRef<PendingTransfer | null>(null);

  const ids = ctx ? userSpaceIds(ctx.session) : [];
  useEffect(() => {
    if (p.spaceId !== undefined) return;
    void loadLastSpace().then((id) => setSpaceId((cur) => cur ?? (id && ids.includes(id) ? id : ids[0])));
  }, []);

  const sid = spaceId && ids.includes(spaceId) ? spaceId : ids[0];
  const state = ctx && sid ? ctx.engine.state(sid) : undefined;
  const meta = state?.meta;
  const currencies = meta?.currencies ?? [];
  const base = meta?.baseCurrency ?? currencies[0] ?? '';
  const cur = currency && currencies.includes(currency) ? currency : base;
  const cats = useMemo(() => Object.values(state?.category ?? {}).filter((c) => !c.archived), [state]);
  const targets = ctx ? ids.filter((id) => id !== sid) : [];
  const tgt = targets.includes(target) ? target : targets[0] ?? '';
  const openDebts = Object.values(state?.debt ?? {}).filter((d) => !d.closed);
  const debt = state?.debt[debtId] && !state.debt[debtId].closed ? state.debt[debtId] : openDebts[0];

  if (!ctx || !sid) return null;
  const { engine, session, numberFormat } = ctx;

  const minor = parseAmount(amount);
  const toMinor = parseAmount(toAmount);
  const toCur = toCurrency && currencies.includes(toCurrency) && toCurrency !== cur ? toCurrency : currencies.find((c) => c !== cur) ?? '';
  const positive = minor !== null && minor > 0;
  let valid = positive && validDate(date);
  if (mode === 'transfer') valid = valid && tgt !== '';
  if (mode === 'exchange') valid = valid && toMinor !== null && toMinor > 0 && currencies.length >= 2 && toCur !== '';
  if (mode === 'debt') valid = valid && !!debt;

  const pickMode = (m: Mode) => {
    if (mode === 'debt' && m !== 'debt') setAmount('');
    setMode(m);
    setStatus('');
    if (m === 'debt') prefillDebt(debt?.id);
  };
  const prefillDebt = (id?: ID) => {
    const d = id ? state?.debt[id] : undefined;
    if (!d || !state) return;
    setDebtId(d.id);
    const next = unpaidSchedule(state, d.id, todayISO())[0]?.amount ?? d.installment;
    setAmount(plainAmount(next, numberFormat.decimal));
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
          data: { kind: 'expense', date, amount: minor, currency: debt.currency, debtId: debt.id, ...(categoryId ? { categoryId } : {}), ...noteVal, enteredBy: session.userId },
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
  return (
    <div class="card">
      <h2 class="page-title">{t('add.title')}</h2>
      <div class="tabs" role="tablist">
        {MODES.map((m) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} class={mode === m ? '' : 'secondary'} onClick={() => pickMode(m)}>
            {t(LABEL[m])}
          </button>
        ))}
      </div>

      {ids.length > 1 ? (
        <SpacePicker
          value={sid}
          options={ids.map((id) => ({ id, name: spaceName(engine.state(id), id) }))}
          onChange={(id) => {
            setSpaceId(id);
            setCategoryId('');
            setCurrency('');
            setDebtId('');
            setStatus('');
          }}
        />
      ) : null}

      {mode === 'exchange' && currencies.length < 2 ? <p class="note">{t('add.needTwoCurrencies')}</p> : null}
      {mode === 'transfer' && targets.length === 0 ? <p class="note">{t('add.noTarget')}</p> : null}
      {mode === 'debt' && openDebts.length === 0 ? <p class="note">{t('add.debt.none')}</p> : null}

      {mode === 'transfer' && targets.length > 0 ? (
        <SpacePicker label={t('add.targetSpace')} value={tgt} options={targets.map((id) => ({ id, name: spaceName(engine.state(id), id) }))} onChange={setTarget} />
      ) : null}

      {mode === 'debt' && openDebts.length > 0 ? (
        <div class="field">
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

      <AmountInput big label={mode === 'exchange' ? t('add.fromAmount') : t('add.amount')} value={amount} onInput={setAmount} currency={mode === 'debt' ? debt?.currency : cur} format={numberFormat} />

      {mode === 'exchange' ? (
        <>
          {currencies.length > 1 ? <CurrencySelect label={t('add.fromCurrency')} value={cur} options={currencies} onChange={setCurrency} /> : null}
          <AmountInput label={t('add.toAmount')} value={toAmount} onInput={setToAmount} currency={toCur || undefined} format={numberFormat} />
          {currencies.length > 1 ? <CurrencySelect label={t('add.toCurrency')} value={toCur} options={currencies.filter((c) => c !== cur)} onChange={setToCurrency} /> : null}
          {positive && toMinor !== null && toMinor > 0 ? <p class="ok">{t('add.rate', { rate: rateText(minor, toMinor, numberFormat.decimal) })}</p> : null}
        </>
      ) : mode !== 'debt' && currencies.length > 1 ? (
        <CurrencySelect value={cur} options={currencies} onChange={setCurrency} />
      ) : null}

      {showCats ? (
        <div class="field">
          <span class="lbl">{t('add.category')}</span>
          <div class="catgrid">
            {cats.map((c) => (
              <button key={c.id} type="button" class={categoryId === c.id ? '' : 'secondary'} aria-pressed={categoryId === c.id} onClick={() => setCategoryId(categoryId === c.id ? '' : c.id)}>
                <span aria-hidden="true">{c.icon}</span> {c.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div class="field">
        <label>
          <span>{t('add.note')}</span>
          <input type="text" value={note} autoComplete="off" onInput={(e) => setNote(e.currentTarget.value)} />
        </label>
      </div>
      <div class="field">
        <label>
          <span>{t('add.date')}</span>
          <input type="date" value={date} onInput={(e) => setDate(e.currentTarget.value)} />
        </label>
      </div>

      {status === 'saved' ? <p class="ok" role="status">{t('add.saved')}</p> : null}
      {status === 'partial' ? <p class="error" role="alert">{t('add.partial')}</p> : null}
      {status === 'failed' ? <p class="error" role="alert">{t('add.saveFailed')}</p> : null}
      <div class="row">
        <button type="button" disabled={!valid || busy} onClick={() => void save()}>
          {t('add.save')}
        </button>
        <a href={`#/s/${encodeURIComponent(sid)}/tx`}>{t('home.list')}</a>
      </div>
    </div>
  );
}
