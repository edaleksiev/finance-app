import { useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount, parseAmount, type Currency } from '../../core/money';
import { periodOf, todayISO } from '../../core/period';
import type { ID, Recurring as Rec } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount } from '../components/Amount';
import { parseInt10, useSaver, validPeriodKey } from '../components/forms';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';

export function Recurring(p: ScreenCtx & { spaceId: ID }) {
  const ctx = useCtx(p);
  const state = ctx?.engine.state(p.spaceId);
  const startDay = state?.meta?.periodStartDay ?? 1;
  const saver = useSaver();
  const [editing, setEditing] = useState<ID>(''); // '' = new
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<Currency>('');
  const [categoryId, setCategoryId] = useState<ID>('');
  const [day, setDay] = useState('1');
  const [from, setFrom] = useState(() => periodOf(todayISO(), startDay).key);
  const [to, setTo] = useState('');
  const [debtId, setDebtId] = useState<ID>('');
  const [confirmId, setConfirmId] = useState<ID>('');
  const [tried, setTried] = useState(false);
  if (!ctx || !state) return null;
  const { engine, numberFormat } = ctx;
  const fmt = (v: number, c: string) => formatAmount(v, c, numberFormat);
  const currencies = state.meta?.currencies ?? [];
  const cur = currency && currencies.includes(currency) ? currency : state.meta?.baseCurrency ?? currencies[0] ?? '';
  const cats = Object.values(state.category).filter((c) => !c.archived);
  const debts = Object.values(state.debt);
  const nowKey = periodOf(todayISO(), startDay).key;

  const minor = parseAmount(amount);
  const dayN = parseInt10(day);
  const toKey = to.trim();
  const valid =
    name.trim() !== '' && cur !== '' && minor !== null && minor > 0 && dayN !== null && dayN >= 1 && dayN <= 31 &&
    validPeriodKey(from) && (toKey === '' || (validPeriodKey(toKey) && toKey >= from));

  const reset = () => {
    setEditing(''); setName(''); setKind('expense'); setAmount(''); setCurrency(''); setCategoryId(''); setDay('1');
    setFrom(nowKey); setTo(''); setDebtId(''); setTried(false);
  };
  const startEdit = (r: Rec) => {
    setEditing(r.id); setName(r.name); setKind(r.kind); setAmount(plainAmount(r.amount, numberFormat.decimal)); setCurrency(r.currency);
    setCategoryId(r.categoryId ?? ''); setDay(String(r.dayOfMonth)); setFrom(r.fromPeriod); setTo(r.toPeriod ?? ''); setDebtId(r.debtId ?? ''); setTried(false);
  };

  const save = async () => {
    setTried(true);
    if (!valid) return;
    const data = {
      name: name.trim(), kind, amount: minor!, currency: cur, dayOfMonth: dayN!, fromPeriod: from,
      ...(categoryId ? { categoryId } : {}), ...(toKey ? { toPeriod: toKey } : {}), ...(debtId ? { debtId } : {}),
    };
    const ok = await saver.run(async () => {
      if (editing) {
        // patch cannot drop keys, so edit = full put over the same id
        await engine.record(p.spaceId, { op: 'put', type: 'recurring', key: editing, data });
      } else await engine.record(p.spaceId, { op: 'put', type: 'recurring', key: newId(), data });
    });
    if (ok) reset();
  };
  const del = async (id: ID) => {
    if (await saver.run(async () => void (await engine.record(p.spaceId, { op: 'del', type: 'recurring', key: id })))) {
      setConfirmId('');
      if (editing === id) reset();
    }
  };

  const all = Object.values(state.recurring).sort((a, b) => a.name.localeCompare(b.name));
  const isEnded = (r: Rec) => r.toPeriod !== undefined && r.toPeriod < nowKey;
  const row = (r: Rec) => (
    <li key={r.id} class="spread" data-testid={`rec-${r.id}`}>
      <span>
        <strong>{r.name}</strong>
        <br />
        <small>
          {t('rec.line', { day: r.dayOfMonth, amount: fmt(r.kind === 'expense' ? -r.amount : r.amount, r.currency), from: r.fromPeriod, to: r.toPeriod ?? t('rec.open') })}
        </small>
      </span>
      {confirmId === r.id ? (
        <span role="group">
          <small>{t('common.confirmDelete')}</small>
          <button type="button" disabled={saver.busy} onClick={() => void del(r.id)}>{t('common.confirmYes')}</button>
          <button type="button" class="secondary" onClick={() => setConfirmId('')}>{t('common.cancel')}</button>
        </span>
      ) : (
        <span class="row">
          <button type="button" class="secondary" onClick={() => startEdit(r)}>{t('common.edit')}</button>
          <button type="button" class="secondary" onClick={() => setConfirmId(r.id)}>{t('common.delete')}</button>
        </span>
      )}
    </li>
  );
  const active = all.filter((r) => !isEnded(r));
  const ended = all.filter(isEnded);

  return (
    <div class="card">
      <h2 class="page-title">{t('recur.title')}</h2>
      <p><a href={`#/s/${encodeURIComponent(p.spaceId)}`}>{t('common.backDash')}</a></p>
      <p class="note">{spaceName(state, p.spaceId)}</p>
      {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}
      <section class="section">
        <h2>{t('rec.active')}</h2>
        {active.length === 0 ? <p class="note">{t('rec.none')}</p> : null}
        <ul class="list">{active.map(row)}</ul>
      </section>
      {ended.length > 0 ? (
        <section class="section">
          <h2>{t('rec.ended')}</h2>
          <ul class="list">{ended.map(row)}</ul>
        </section>
      ) : null}

      <section class="section">
        <h2>{editing ? t('rec.editTitle') : t('rec.new')}</h2>
        <div class="field">
          <label>
            <span>{t('rec.name')}</span>
            <input type="text" value={name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('rec.kind')}</span>
            <select value={kind} onChange={(e) => setKind(e.currentTarget.value as 'expense' | 'income')}>
              <option value="expense">{t('rec.expense')}</option>
              <option value="income">{t('rec.income')}</option>
            </select>
          </label>
        </div>
        <AmountInput label={t('rec.amount')} value={amount} onInput={setAmount} />
        {currencies.length > 1 ? <CurrencySelect label={t('rec.currency')} value={cur} options={currencies} onChange={setCurrency} /> : null}
        <div class="field">
          <label>
            <span>{t('rec.category')}</span>
            <select value={categoryId} onChange={(e) => setCategoryId(e.currentTarget.value)}>
              <option value="">{t('rec.noCategory')}</option>
              {cats.map((c) => (
                <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
              ))}
            </select>
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('rec.day')}</span>
            <input type="text" inputMode="numeric" value={day} autoComplete="off" onInput={(e) => setDay(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('rec.from')}</span>
            <input type="text" value={from} autoComplete="off" onInput={(e) => setFrom(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('rec.to')}</span>
            <input type="text" value={to} autoComplete="off" onInput={(e) => setTo(e.currentTarget.value)} />
          </label>
        </div>
        <div class="field">
          <label>
            <span>{t('rec.debt')}</span>
            <select value={debtId} onChange={(e) => setDebtId(e.currentTarget.value)}>
              <option value="">{t('rec.noDebt')}</option>
              {debts.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </label>
        </div>
        {tried && !valid ? <p class="error" role="alert">{t('rec.invalid')}</p> : null}
        <div class="row">
          <button type="button" disabled={saver.busy} onClick={() => void save()}>{t('common.save')}</button>
          {editing ? <button type="button" class="secondary" onClick={reset}>{t('common.cancel')}</button> : null}
        </div>
      </section>
    </div>
  );
}
