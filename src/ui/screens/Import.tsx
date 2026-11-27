import { useMemo, useRef, useState } from 'preact/hooks';
import { formatAmount, parseAmount, type Minor } from '../../core/money';
import type { ID } from '../../domain/types';
import { commitImport, frequentAmounts, planImport, readWorkbook, type AmountRule, type CommitResult, type ImportMapping, type Workbook } from '../../import/excel';
import { t } from '../../i18n';
import { parseInt10 } from '../components/forms';
import { go } from '../router';
import { spaceName, useCtx, userSpaceIds, type ScreenCtx } from '../ctx';

interface RuleDraft { amount: string; tolerance: string; fromPeriod: string; toPeriod: string; action: AmountRule['action']; categoryId: ID; counterpartSpaceId: ID; debtId: ID }
interface SumRow { row: string; as: 'income' | 'transferIn' | 'transferOut' | 'expense'; counterpartSpaceId: ID; categoryId: ID; label: string; enteredBy: ID }

const ACTIONS: AmountRule['action'][] = ['category', 'transferOut', 'transferIn', 'skip', 'debtPayment'];
const ACTION_KEY = { category: 'import.act.category', transferOut: 'import.act.transferOut', transferIn: 'import.act.transferIn', skip: 'import.act.skip', debtPayment: 'import.act.debt' } as const;
const AS = ['income', 'expense', 'transferIn', 'transferOut'] as const;
const AS_KEY = { income: 'import.as.income', expense: 'import.as.expense', transferIn: 'import.as.transferIn', transferOut: 'import.as.transferOut' } as const;
const plainMinor = (v: Minor) => (v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2).replace('.', ','));
const periodOk = (s: string) => s === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(s.trim());

function toRule(d: RuleDraft): AmountRule | null {
  const amount = parseAmount(d.amount);
  const tol = d.tolerance.trim() === '' ? 0 : parseAmount(d.tolerance);
  if (amount === null || amount <= 0 || tol === null || !periodOk(d.fromPeriod) || !periodOk(d.toPeriod)) return null;
  return {
    amount, tolerance: tol, action: d.action,
    ...(d.fromPeriod.trim() ? { fromPeriod: d.fromPeriod.trim() } : {}),
    ...(d.toPeriod.trim() ? { toPeriod: d.toPeriod.trim() } : {}),
    ...(d.categoryId ? { categoryId: d.categoryId } : {}),
    ...(d.counterpartSpaceId ? { counterpartSpaceId: d.counterpartSpaceId } : {}),
    ...(d.debtId ? { debtId: d.debtId } : {}),
  };
}

/** Admin-only wizard for a legacy workbook. File, mapping and rules live only in this component's state. */
export function Import(p: ScreenCtx) {
  const ctx = useCtx(p);
  const [wb, setWb] = useState<Workbook | null>(null);
  const [fileErr, setFileErr] = useState(false);
  const [sheet, setSheet] = useState('');
  const [target, setTarget] = useState<ID>('');
  const [headerRow, setHeaderRow] = useState('1');
  const [firstCol, setFirstCol] = useState('2');
  const [lastCol, setLastCol] = useState('2');
  const [means, setMeans] = useState<'periodStart' | 'periodEnd'>('periodEnd');
  const [startDay, setStartDay] = useState('1');
  const [blockFrom, setBlockFrom] = useState('2');
  const [blockTo, setBlockTo] = useState('2');
  const [sumRows, setSumRows] = useState<SumRow[]>([]);
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);

  const ids = ctx ? userSpaceIds(ctx.session) : [];
  const tgt = ids.includes(target) ? target : ids[0] ?? '';
  const targetState = ctx && tgt ? ctx.engine.state(tgt) : undefined;
  const sh = wb?.sheets.find((s) => s.name === sheet) ?? wb?.sheets[0];

  const n = (s: string) => parseInt10(s);
  const mapping: ImportMapping | null = useMemo(() => {
    const hr = n(headerRow), fc = n(firstCol), lc = n(lastCol), sd = n(startDay), bf = n(blockFrom), bt = n(blockTo);
    if (!sh || !tgt || !hr || !fc || !lc || !sd || sd > 31 || lc < fc) return null;
    const rows = sumRows.flatMap((r) => {
      const row = n(r.row);
      return row ? [{ row: row - 1, as: r.as, label: r.label, ...(r.counterpartSpaceId ? { counterpartSpaceId: r.counterpartSpaceId } : {}), ...(r.categoryId ? { categoryId: r.categoryId } : {}), ...(r.enteredBy ? { enteredBy: r.enteredBy } : {}) }] : [];
    });
    return {
      sheet: sh.name, targetSpaceId: tgt, headerRow: hr - 1, firstCol: fc - 1, lastCol: lc - 1, headerMeans: means, startDay: sd,
      ...(bf && bt && bt >= bf ? { block: { fromRow: bf - 1, toRow: bt - 1 } } : {}), rows,
    };
  }, [sh, tgt, headerRow, firstCol, lastCol, means, startDay, blockFrom, blockTo, sumRows]);

  const valid = rules.map(toRule);
  const effective = valid.filter((r): r is AmountRule => r !== null);
  const plan = useMemo(() => (wb && mapping && ctx ? planImport(wb, mapping, effective, ctx.session.userId, (id) => ctx.engine.state(id).meta?.baseCurrency) : []), [wb, mapping, rules, ctx?.session.userId]);
  const suggestions = useMemo(() => (wb && mapping ? frequentAmounts(wb, mapping) : []), [wb, mapping]);

  if (!ctx) return null;
  const { engine, session, numberFormat } = ctx;
  const cur = targetState?.meta?.baseCurrency ?? '';
  const fmt = (v: Minor) => formatAmount(v, cur, numberFormat);
  const cats = Object.values(targetState?.category ?? {}).filter((c) => !c.archived);
  const debts = Object.values(targetState?.debt ?? {}).filter((d) => !d.closed);
  const members = targetState?.meta?.members ?? [];
  const names = ids.map((id) => ({ id, name: spaceName(engine.state(id), id) }));
  const held = new Set(session.keyring.spaceIds());
  const recordable = plan.flatMap((x) => x.items).filter((i) => i.kind !== 'skip' && held.has(i.spaceId)).length;
  const curMismatch = (id: ID) => !!id && !!cur && !!engine.state(id).meta?.baseCurrency && engine.state(id).meta?.baseCurrency !== cur;
  const ignoredTotal = plan.reduce((s, x) => s + x.ignored, 0);

  const pickFile = async (f: File | undefined) => {
    setFileErr(false);
    setResult(null);
    setProgress(null);
    if (!f) return;
    try {
      const w = await readWorkbook(f);
      setWb(w);
      selectSheet(w, w.sheets[0]?.name ?? '');
    } catch {
      setWb(null);
      setFileErr(true);
    }
  };
  const selectSheet = (w: Workbook, name: string) => {
    const s = w.sheets.find((x) => x.name === name);
    setSheet(name);
    setRules([]);
    setSumRows([]);
    if (!s) return;
    setHeaderRow('1');
    setFirstCol('2');
    setLastCol(String(Math.max(2, ...s.rows.map((r) => r.length))));
    setBlockFrom('2');
    setBlockTo(String(Math.max(2, s.rows.length)));
  };
  const pickTarget = (id: ID) => {
    setTarget(id);
    const d = engine.state(id).meta?.periodStartDay;
    if (d) setStartDay(String(d));
    setRules([]);
    setSumRows([]);
  };
  const upd = (i: number, patch: Partial<RuleDraft>) => setRules((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const updRow = (i: number, patch: Partial<SumRow>) => setSumRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const newRule = (amount = ''): RuleDraft => ({ amount, tolerance: '0', fromPeriod: '', toPeriod: '', action: 'category', categoryId: '', counterpartSpaceId: '', debtId: '' });

  const commit = async () => {
    if (inflight.current || !plan.length || recordable === 0) return;
    inflight.current = true;
    setBusy(true);
    setResult(null);
    setProgress({ done: 0, total: recordable });
    try {
      const r = await commitImport(engine, plan, { canWrite: (id) => held.has(id), onProgress: (done, total) => setProgress({ done, total }) });
      setResult(r);
    } catch {
      setResult({ recorded: 0, existing: 0, total: recordable, failed: true });
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  const num = (label: string, value: string, set: (v: string) => void) => (
    <div class="field">
      <label>
        <span>{label}</span>
        <input type="text" inputMode="numeric" value={value} onInput={(e) => set(e.currentTarget.value)} />
      </label>
    </div>
  );
  const sel = <T extends string>(label: string, value: T, opts: { id: T; name: string }[], set: (v: T) => void) => (
    <div class="field">
      <label>
        <span>{label}</span>
        <select value={value} onChange={(e) => set(e.currentTarget.value as T)}>
          {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
    </div>
  );
  const catOpts = [{ id: '', name: t('tx.uncategorized') }, ...cats.map((c) => ({ id: c.id, name: c.name }))];
  const spaceOpts = [{ id: '', name: t('import.noCounterpart') }, ...names.filter((x) => x.id !== tgt)];

  return (
    <div class="card">
      <p><button type="button" class="link" onClick={() => (history.length > 1 ? history.back() : go('/settings'))}>{t('settings.back')}</button></p>
      <h2 class="page-title">{t('import.title')}</h2>
      <p class="note">{t('import.intro')}</p>

      <section class="section">
        <h2>{t('import.file')}</h2>
        <div class="field">
          <label>
            <span>{t('import.pickFile')}</span>
            <input type="file" accept=".xlsx" onChange={(e) => void pickFile(e.currentTarget.files?.[0])} />
          </label>
        </div>
        {fileErr ? <p class="err" role="alert">{t('import.fileFailed')}</p> : null}
      </section>

      {wb && sh ? (
        <>
          <section class="section">
            <h2>{t('import.mapping')}</h2>
            {sel(t('import.sheet'), sh.name, wb.sheets.map((s) => ({ id: s.name, name: s.name })), (v) => selectSheet(wb, v))}
            {sel(t('import.target'), tgt, names, pickTarget)}
            {num(t('import.headerRow'), headerRow, setHeaderRow)}
            {num(t('import.firstCol'), firstCol, setFirstCol)}
            {num(t('import.lastCol'), lastCol, setLastCol)}
            {sel(t('import.headerMeans'), means, [{ id: 'periodEnd', name: t('import.means.end') }, { id: 'periodStart', name: t('import.means.start') }], setMeans)}
            {num(t('import.startDay'), startDay, setStartDay)}
            {num(t('import.blockFrom'), blockFrom, setBlockFrom)}
            {num(t('import.blockTo'), blockTo, setBlockTo)}
            {!mapping ? <p class="note">{t('import.mappingInvalid')}</p> : null}
            {mapping && plan.length === 0 ? <p class="note">{t('import.noPeriods')}</p> : null}
          </section>

          <section class="section">
            <h2>{t('import.summaryRows')}</h2>
            <p class="note">{t('import.summaryHelp')}</p>
            {sumRows.map((r, i) => (
              <fieldset key={i} class="field">
                {num(t('import.rowNo'), r.row, (v) => updRow(i, { row: v }))}
                <div class="field"><label><span>{t('import.rowLabel')}</span><input type="text" value={r.label} onInput={(e) => updRow(i, { label: e.currentTarget.value })} /></label></div>
                {sel(t('import.rowAs'), r.as, AS.map((a) => ({ id: a, name: t(AS_KEY[a]) })), (v) => updRow(i, { as: v }))}
                {r.as === 'transferIn' || r.as === 'transferOut' ? sel(t('import.counterpart'), r.counterpartSpaceId, spaceOpts, (v) => updRow(i, { counterpartSpaceId: v })) : null}
                {(r.as === 'transferIn' || r.as === 'transferOut') && curMismatch(r.counterpartSpaceId) ? <p class="note" role="alert">{t('import.currencyMismatch')}</p> : null}
                {r.as === 'income' || r.as === 'expense' ? sel(t('add.category'), r.categoryId, catOpts, (v) => updRow(i, { categoryId: v })) : null}
                {sel(t('import.member'), r.enteredBy, [{ id: '', name: t('import.me') }, ...members.map((m) => ({ id: m.userId, name: m.displayName }))], (v) => updRow(i, { enteredBy: v }))}
                <button type="button" class="secondary" onClick={() => setSumRows((rs) => rs.filter((_, k) => k !== i))}>{t('common.delete')}</button>
              </fieldset>
            ))}
            <button type="button" class="secondary" onClick={() => setSumRows((rs) => [...rs, { row: '', as: 'income', counterpartSpaceId: '', categoryId: '', label: '', enteredBy: '' }])}>{t('import.addSummaryRow')}</button>
          </section>

          <section class="section">
            <h2>{t('import.rules')}</h2>
            <p class="note">{t('import.rulesHelp')}</p>
            {suggestions.length > 0 ? (
              <div>
                <p class="lbl">{t('import.frequent')}</p>
                {suggestions.map((s) => (
                  <button key={s.amount} type="button" class="secondary" onClick={() => setRules((rs) => [...rs, newRule(plainMinor(s.amount))])}>
                    {t('import.suggestion', { amount: fmt(s.amount), n: s.periods })}
                  </button>
                ))}
              </div>
            ) : null}
            {rules.map((r, i) => (
              <fieldset key={i} class="field" aria-label={t('import.rule', { n: i + 1 })}>
                <legend>{t('import.rule', { n: i + 1 })}</legend>
                <div class="field"><label><span>{t('import.ruleAmount')}</span><input type="text" inputMode="decimal" value={r.amount} onInput={(e) => upd(i, { amount: e.currentTarget.value })} /></label></div>
                <div class="field"><label><span>{t('import.ruleTolerance')}</span><input type="text" inputMode="decimal" value={r.tolerance} onInput={(e) => upd(i, { tolerance: e.currentTarget.value })} /></label></div>
                <div class="field"><label><span>{t('import.ruleFrom')}</span><input type="text" placeholder="YYYY-MM" value={r.fromPeriod} onInput={(e) => upd(i, { fromPeriod: e.currentTarget.value })} /></label></div>
                <div class="field"><label><span>{t('import.ruleTo')}</span><input type="text" placeholder="YYYY-MM" value={r.toPeriod} onInput={(e) => upd(i, { toPeriod: e.currentTarget.value })} /></label></div>
                {sel(t('import.ruleAction'), r.action, ACTIONS.map((a) => ({ id: a, name: t(ACTION_KEY[a]) })), (v) => upd(i, { action: v }))}
                {r.action === 'category' || r.action === 'debtPayment' ? sel(t('add.category'), r.categoryId, catOpts, (v) => upd(i, { categoryId: v })) : null}
                {r.action === 'transferOut' || r.action === 'transferIn' ? sel(t('import.counterpart'), r.counterpartSpaceId, spaceOpts, (v) => upd(i, { counterpartSpaceId: v })) : null}
                {(r.action === 'transferOut' || r.action === 'transferIn') && curMismatch(r.counterpartSpaceId) ? <p class="note" role="alert">{t('import.currencyMismatch')}</p> : null}
                {r.action === 'debtPayment' ? sel(t('add.debt.choose'), r.debtId, [{ id: '', name: '-' }, ...debts.map((d) => ({ id: d.id, name: d.name }))], (v) => upd(i, { debtId: v })) : null}
                {valid[i] === null ? <p class="err" role="alert">{t('import.ruleInvalid')}</p> : null}
                {r.action === 'debtPayment' && !r.debtId ? <p class="note">{t('import.ruleNeedsDebt')}</p> : null}
                <button type="button" class="secondary" onClick={() => setRules((rs) => rs.filter((_, k) => k !== i))}>{t('common.delete')}</button>
              </fieldset>
            ))}
            <button type="button" class="secondary" onClick={() => setRules((rs) => [...rs, newRule()])}>{t('import.addRule')}</button>
          </section>

          {plan.length > 0 ? (
            <section class="section">
              <h2>{t('import.preview')}</h2>
              <div class="tablewrap">
                <table class="histtable">
                  <thead>
                    <tr>
                      <th>{t('import.col.period')}</th><th>{t('import.col.count')}</th><th>{t('import.col.total')}</th>
                      <th>{t('import.col.skipped')}</th><th>{t('import.col.sheet')}</th><th>{t('import.col.summary')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.map((x) => (
                      <tr key={x.periodKey}>
                        <td>{x.periodKey}</td>
                        <td>{x.items.filter((i) => i.kind !== 'skip' && i.primary).length}</td>
                        <td>{fmt(x.total)}</td>
                        <td>{fmt(x.skipped)}</td>
                        <td>{fmt(x.sheetTotal)}{x.total + x.skipped !== x.sheetTotal ? ' !' : ''}</td>
                        <td>{fmt(x.summaryTotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {ignoredTotal > 0 ? <p class="note">{t('import.ignored', { n: ignoredTotal })}</p> : null}
              <p class="note">{t('import.currencyNote', { cur })}</p>
              <button type="button" disabled={busy || recordable === 0} onClick={() => void commit()}>
                {busy ? t('common.working') : t('import.commit', { n: recordable })}
              </button>
              {progress && busy ? <p role="status">{t('import.progress', { done: progress.done, total: progress.total })}</p> : null}
              {result && !result.failed ? <p class="ok" role="status">{t('import.done', { recorded: result.recorded, existing: result.existing })}</p> : null}
              {result?.failed ? <p class="err" role="alert">{t('import.partial', { recorded: result.recorded, total: result.total })}</p> : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
