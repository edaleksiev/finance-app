import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { newId } from '../../core/ids';
import { formatAmount, parseAmount, type Currency } from '../../core/money';
import { periodOf, todayISO } from '../../core/period';
import type { ID, Recurring as Rec } from '../../domain/types';
import { t } from '../../i18n';
import { AmountInput, CurrencySelect, plainAmount } from '../components/Amount';
import { parseInt10, useSaver, validPeriodKey } from '../components/forms';
import { spaceName, useCtx, type ScreenCtx } from '../ctx';
import { Icon } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Table } from '../kit/Table';


/** Ends before it starts: never runs (a recurring item kept from a deleted loan whose periods were all unsettled). */
const inert = (r: { fromPeriod: string; toPeriod?: string }) => r.toPeriod !== undefined && r.toPeriod < r.fromPeriod;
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
    setCategoryId(r.categoryId ?? ''); setDay(String(r.dayOfMonth)); setFrom(r.fromPeriod);
    // an inert item (it ends before it starts, e.g. kept from a deleted loan) opens with a valid one-period range
    setTo(r.toPeriod === undefined ? '' : inert(r) ? r.fromPeriod : r.toPeriod); setDebtId(r.debtId ?? ''); setTried(false);
  };

  const save = async () => {
    setTried(true);
    if (!valid) return;
    const data = {
      name: name.trim(), kind, amount: minor!, currency: cur, dayOfMonth: dayN!, fromPeriod: from,
      ...(kind === 'expense' && categoryId ? { categoryId } : {}), ...(toKey ? { toPeriod: toKey } : {}), ...(debtId ? { debtId } : {}),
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
  const isEnded = (r: Rec) => r.toPeriod !== undefined && (r.toPeriod < nowKey || inert(r));
  const catOf = (r: Rec) => (r.categoryId ? state.category[r.categoryId] : undefined);
  const table = (list: Rec[]) => (
    <Table
      class="mg-rec-table"
      empty={t('rec.none')}
      columns={[
        { key: 'name', header: t('rec.name'), class: 'c-name' },
        { key: 'kind', header: t('rec.kind'), class: 'c-kind' },
        { key: 'amount', header: t('rec.amount'), align: 'right', class: 'c-amt' },
        { key: 'day', header: t('rec.dayShort'), align: 'right', class: 'c-day' },
        { key: 'period', header: t('rec.col.period'), class: 'c-period' },
        { key: 'act', header: t('common.actions'), align: 'right', class: 'mg-act' },
      ]}
      rowProps={(i) => ({ key: list[i].id, testId: `rec-${list[i].id}`, class: editing === list[i].id ? 'editing' : undefined })}
      rows={list.map((r) => {
        const c = catOf(r);
        return {
          name: (
            <span class="mg-name">
              <span class={`mg-icon sm ${r.kind === 'income' ? 'tone-green' : 'tone-coral'}`} aria-hidden="true">
                {c ? <span class="mg-emoji">{c.icon}</span> : <Icon name={r.debtId ? 'loans' : 'recurring'} size={18} />}
              </span>
              <span class="mg-name-text">
                <strong>{r.name}</strong>
                {c ? <small>{c.name}</small> : null}
              </span>
            </span>
          ),
          kind: <Badge tone={r.kind === 'income' ? 'green' : 'coral'}>{r.kind === 'income' ? t('rec.income') : t('rec.expense')}</Badge>,
          amount: <span class={`mg-amt${r.kind === 'income' ? ' in' : ''}`}>{fmt(r.kind === 'expense' ? -r.amount : r.amount, r.currency)}</span>,
          day: r.dayOfMonth,
          period: inert(r) ? t('rec.ended') : `${r.fromPeriod} – ${r.toPeriod ?? t('rec.open')}`,
          act:
            confirmId === r.id ? (
              <span role="group" class="mg-confirm">
                <small>{t('common.confirmDelete')}</small>
                <Button class="danger sm" disabled={saver.busy} onClick={() => void del(r.id)}>{t('common.confirmYes')}</Button>
                <Button variant="outline" class="sm" onClick={() => setConfirmId('')}>{t('common.cancel')}</Button>
              </span>
            ) : (
              <span class="mg-row-btns">
                <Button variant="ghost" class="sm" onClick={() => startEdit(r)}>{t('common.edit')}</Button>
                <Button variant="ghost" class="sm mg-del" onClick={() => setConfirmId(r.id)}>{t('common.delete')}</Button>
              </span>
            ),
        };
      })}
    />
  );
  const active = all.filter((r) => !isEnded(r));
  const ended = all.filter(isEnded);
  const field = (label: string, input: ComponentChildren) => (
    <div class="field">
      <label>
        <span>{label}</span>
        {input}
      </label>
    </div>
  );

  return (
    <div class="dash mg mg-rec">
      <div class="dash-head">
        <div>
          <h2 class="dash-title">{t('recur.title')}</h2>
          <p class="dash-period">{spaceName(state, p.spaceId)}</p>
        </div>
        <div class="dash-head-actions">
          <a class="k-btn outline" href="#/dashboard">{t('common.backDash')}</a>
        </div>
      </div>
      {saver.err ? <p class="error" role="alert">{t('common.saveFailed')}</p> : null}
      <div class="dash-row mg-split">
        <div class="mg-col">
          <Card title={t('rec.active')} subtitle={t('rec.count', { n: active.length })} class="mg-table">
            {table(active)}
          </Card>
          {ended.length > 0 ? (
            <Card title={t('rec.ended')} subtitle={t('rec.count', { n: ended.length })} class="mg-table">
              {table(ended)}
            </Card>
          ) : null}
        </div>

        <Card title={editing ? t('rec.editTitle') : t('rec.new')} class="mg-form-card">
          <div class="mg-fields one">
            {field(t('rec.name'), <input type="text" value={name} autoComplete="off" onInput={(e) => setName(e.currentTarget.value)} />)}
            {field(
              t('rec.kind'),
              <select value={kind} onChange={(e) => setKind(e.currentTarget.value as 'expense' | 'income')}>
                <option value="expense">{t('rec.expense')}</option>
                <option value="income">{t('rec.income')}</option>
              </select>,
            )}
            <AmountInput label={t('rec.amount')} value={amount} onInput={setAmount} />
            {currencies.length > 1 ? <CurrencySelect label={t('rec.currency')} value={cur} options={currencies} onChange={setCurrency} /> : null}
            {kind === 'expense' ? field(
              t('rec.category'),
              <select value={categoryId} onChange={(e) => setCategoryId(e.currentTarget.value)}>
                <option value="">{t('rec.noCategory')}</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                ))}
              </select>,
            ) : null}
            {field(t('rec.day'), <input type="text" inputMode="numeric" value={day} autoComplete="off" onInput={(e) => setDay(e.currentTarget.value)} />)}
            <div class="mg-pair">
              {field(t('rec.from'), <input type="text" value={from} autoComplete="off" onInput={(e) => setFrom(e.currentTarget.value)} />)}
              {field(t('rec.to'), <input type="text" value={to} autoComplete="off" onInput={(e) => setTo(e.currentTarget.value)} />)}
            </div>
            {field(
              t('rec.debt'),
              <select value={debtId} onChange={(e) => setDebtId(e.currentTarget.value)}>
                <option value="">{t('rec.noDebt')}</option>
                {debts.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>,
            )}
          </div>
          {tried && !valid ? <p class="error" role="alert">{t('rec.invalid')}</p> : null}
          <div class="mg-actions">
            <Button disabled={saver.busy} onClick={() => void save()}>{t('common.save')}</Button>
            {editing ? <Button variant="outline" onClick={reset}>{t('common.cancel')}</Button> : null}
          </div>
        </Card>
      </div>
    </div>
  );
}
