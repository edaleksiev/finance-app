import { useMemo, useRef, useState } from 'preact/hooks';
import { formatAmount, type Minor } from '../../core/money';
import type { ID } from '../../domain/types';
import { columnName } from '../../export/xlsx';
import { readWorkbook, type CommitResult, type Workbook } from '../../import/excel';
import { commitRowImport, detectRowColumns, fileCategories, parseRowSheet, planRowImport, type CategoryChoice, type RowColumns, type SkipReason } from '../../import/rows';
import { t, tn } from '../../i18n';
import { parseInt10 } from '../components/forms';
import { useScope } from '../hooks';
import { spaceName, useCtx, userSpaceIds, type ScreenCtx } from '../ctx';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Table } from '../kit/Table';

/** The column fields of the form; '' = none, otherwise the 0-based column index as text. */
interface ColDraft { headerRow: string; date: string; amount: string; note: string; currency: string; category: string }
const SKIP_KEY = { noDate: 'import.row.skip.noDate', noAmount: 'import.row.skip.noAmount', zero: 'import.row.skip.zero' } as const;
const REASONS: SkipReason[] = ['noDate', 'noAmount', 'zero'];

const draftOf = (c: RowColumns | null): ColDraft => {
  const s = (v: number | null) => (v === null ? '' : String(v));
  return c ? { headerRow: String(c.headerRow + 1), date: s(c.date), amount: s(c.amount), note: s(c.note), currency: s(c.currency), category: s(c.category) } : { headerRow: '1', date: '', amount: '', note: '', currency: '', category: '' };
};
const firstDetected = (wb: Workbook) => wb.sheets.find((s) => detectRowColumns(s.rows) !== null);

/** Admin-only import of a transaction list (one row per transaction). File and mapping live only in this component's state. */
export function RowImport(p: ScreenCtx) {
  const ctx = useCtx(p);
  const [wb, setWb] = useState<Workbook | null>(null);
  const [fileErr, setFileErr] = useState(false);
  const [sheet, setSheet] = useState('');
  const [detected, setDetected] = useState(true);
  const [cols, setCols] = useState<ColDraft>(draftOf(null));
  const [target, setTarget] = useState<ID>('');
  const [member, setMember] = useState('');
  /** the user's own picks; a file category without one gets the default (exact name match, else a new category) */
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [newNames, setNewNames] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);

  const { scope } = useScope(p.session);
  const ids = ctx ? userSpaceIds(ctx.session) : [];
  // default target: the single space the view is scoped to (when held), else the first held space
  const scoped = scope.kind === 'space' && ids.includes(scope.spaceId) ? scope.spaceId : undefined;
  const tgt = ids.includes(target) ? target : scoped ?? ids[0] ?? '';
  const targetState = ctx && tgt ? ctx.engine.state(tgt) : undefined;
  const sh = wb?.sheets.find((s) => s.name === sheet) ?? wb?.sheets[0];

  const columns: RowColumns | null = useMemo(() => {
    const hr = parseInt10(cols.headerRow);
    const idx = (s: string) => (s === '' ? null : Number(s));
    const date = idx(cols.date), amount = idx(cols.amount);
    if (!sh || !hr || date === null || amount === null) return null;
    return { headerRow: hr - 1, date, amount, note: idx(cols.note), currency: idx(cols.currency), category: idx(cols.category) };
  }, [sh, cols]);
  const parsed = useMemo(() => (sh && columns ? parseRowSheet(sh.rows, columns) : null), [sh, columns]);

  const meta = targetState?.meta;
  const cats = Object.values(targetState?.category ?? {}).filter((c) => !c.archived);
  const members = meta?.members ?? [];
  const baseCurrency = meta?.baseCurrency ?? '';
  // a member who is not in the (newly chosen) target space falls back to me
  const enteredBy = member && members.some((m) => m.userId === member) ? member : ctx?.session.userId ?? '';
  // only rows that will actually be imported for this target (its currencies) are counted per category
  const importable = useMemo(
    () => (parsed?.items ?? []).filter((i) => (meta?.currencies ?? []).includes(i.currency ?? baseCurrency)),
    [parsed, meta],
  );
  const fileCats = useMemo(() => fileCategories(importable, baseCurrency), [importable, baseCurrency]);

  const noExpense = (name: string) => fileCats.find((x) => x.name === name)?.byCurrency.every((b) => b.expense === 0) ?? false;
  const pickOf = (name: string): string => {
    const own = picks[name];
    if (own !== undefined && (!own.startsWith('e:') || cats.some((c) => c.id === own.slice(2)))) return own;
    // income never gets a category: a category without expense rows defaults to Income
    if (noExpense(name)) return 'income';
    const hit = name.trim() ? cats.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined;
    return hit ? `e:${hit.id}` : 'new';
  };
  const choiceOf = (name: string): CategoryChoice => {
    const v = pickOf(name);
    if (v.startsWith('e:')) return { kind: 'existing', id: v.slice(2) };
    if (v === 'income' || v === 'skip') return { kind: v };
    return { kind: 'new', name: newNames[name] ?? name };
  };
  const plan = useMemo(() => {
    if (!parsed || !ctx || !tgt || !meta) return null;
    const choices: Record<string, CategoryChoice> = {};
    for (const c of fileCats) choices[c.name] = choiceOf(c.name);
    return planRowImport(parsed.items, { spaceId: tgt, currencies: meta.currencies, baseCurrency: meta.baseCurrency, choices, enteredBy });
  }, [parsed, fileCats, picks, newNames, tgt, meta, enteredBy, targetState]);

  if (!ctx) return null;
  const { engine, numberFormat } = ctx;
  const names = ids.map((id) => ({ id, name: spaceName(engine.state(id), id) }));
  const money = (v: Minor, cur: string) => formatAmount(v, cur, numberFormat);

  const resetOutput = () => {
    setResult(null);
    setProgress(null);
  };
  const useSheet = (w: Workbook, name: string) => {
    const s = w.sheets.find((x) => x.name === name);
    const d = s ? detectRowColumns(s.rows) : null;
    setSheet(name);
    setDetected(d !== null);
    setCols(draftOf(d));
    setPicks({});
    setNewNames({});
    resetOutput();
  };
  const pickFile = async (f: File | undefined) => {
    setFileErr(false);
    resetOutput();
    if (!f) return;
    try {
      const w = await readWorkbook(f);
      setWb(w);
      useSheet(w, (firstDetected(w) ?? w.sheets[0])?.name ?? '');
    } catch {
      setWb(null);
      setFileErr(true);
    }
  };
  const setCol = (patch: Partial<ColDraft>) => {
    setCols((c) => ({ ...c, ...patch }));
    setPicks({});
    setNewNames({});
    resetOutput();
  };

  const recordable = plan?.records.length ?? 0;
  const commit = async () => {
    if (inflight.current || !plan || recordable === 0 || !ids.includes(tgt)) return;
    inflight.current = true;
    setBusy(true);
    setResult(null);
    setProgress({ done: 0, total: recordable });
    try {
      setResult(await commitRowImport(engine, plan, { spaceId: tgt, onProgress: (done, total) => setProgress({ done, total }) }));
    } catch {
      setResult({ recorded: 0, existing: 0, total: recordable, failed: true });
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  };

  const sel = (label: string, value: string, opts: { id: string; name: string }[], set: (v: string) => void) => (
    <div class="field">
      <label>
        <span>{label}</span>
        <select value={value} onChange={(e) => set(e.currentTarget.value)}>
          {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
    </div>
  );
  const width = Math.max(0, ...(sh?.rows.map((r) => r.length) ?? [0]));
  const headerCells = sh?.rows[(parseInt10(cols.headerRow) || 1) - 1] ?? [];
  const colOpts = (optional: boolean) => [
    { id: '', name: optional ? t('import.row.noColumn') : '-' },
    ...Array.from({ length: width }, (_, i) => {
      const h = headerCells[i];
      const head = h === null || h === undefined ? '' : String(h instanceof Date ? '' : h).trim();
      return { id: String(i), name: head ? `${columnName(i)}: ${head}` : columnName(i) };
    }),
  ];
  const totals = Object.entries(plan?.totals ?? {});
  const skippedBy = (r: SkipReason) => parsed?.skipped.filter((s) => s.reason === r).length ?? 0;
  const skippedTotal = parsed?.skipped.length ?? 0;
  const mapSkipped = (parsed?.items ?? []).filter((i) => choiceOf(i.category).kind === 'skip').length;
  const curSkipped = plan?.skippedCurrency ?? [];
  const curSkippedCodes = [...new Set(curSkipped.map((i) => i.currency ?? ''))].join(', ');
  const choiceOpts = [
    ...cats.map((c) => ({ id: `e:${c.id}`, name: c.name })),
    { id: 'new', name: t('import.row.newCat') },
    { id: 'income', name: t('import.as.income') },
    { id: 'skip', name: t('import.act.skip') },
  ];

  return (
    <>
      <div class="dash-row mg-split even">
        <Card title={t('import.file')} subtitle={wb ? tn('import.sheets', wb.sheets.length) : undefined}>
          <div class="field mg-file">
            <label>
              <span>{t('import.pickFile')}</span>
              <input type="file" accept=".xlsx" onChange={(e) => void pickFile(e.currentTarget.files?.[0])} />
            </label>
          </div>
          {fileErr ? <p class="error" role="alert">{t('import.fileFailed')}</p> : null}
        </Card>

        {wb && sh ? (
          <Card title={t('import.mapping')}>
            <div class="mg-fields">
              {sel(t('import.sheet'), sh.name, wb.sheets.map((s) => ({ id: s.name, name: s.name })), (v) => useSheet(wb, v))}
              {sel(t('import.target'), tgt, names, (v) => { setTarget(v); setMember(''); setPicks({}); setNewNames({}); resetOutput(); })}
              {sel(t('import.member'), enteredBy === ctx.session.userId ? '' : enteredBy, [{ id: '', name: t('import.me') }, ...members.map((m) => ({ id: m.userId, name: m.displayName }))], (v) => { setMember(v); resetOutput(); })}
              <div class="field">
                <label>
                  <span>{t('import.headerRow')}</span>
                  <input type="text" inputMode="numeric" value={cols.headerRow} onInput={(e) => setCol({ headerRow: e.currentTarget.value })} />
                </label>
              </div>
              {sel(t('import.row.col.date'), cols.date, colOpts(false), (v) => setCol({ date: v }))}
              {sel(t('import.row.col.amount'), cols.amount, colOpts(false), (v) => setCol({ amount: v }))}
              {sel(t('import.row.col.note'), cols.note, colOpts(true), (v) => setCol({ note: v }))}
              {sel(t('import.row.col.currency'), cols.currency, colOpts(true), (v) => setCol({ currency: v }))}
              {sel(t('import.row.col.category'), cols.category, colOpts(true), (v) => setCol({ category: v }))}
            </div>
            {!detected && !columns ? <p class="note" role="status">{t('import.row.notDetected')}</p> : null}
            {!columns ? <p class="note">{t('import.row.needColumns')}</p> : null}
            {columns && parsed && parsed.items.length === 0 ? <p class="note">{t('import.row.noRows')}</p> : null}
          </Card>
        ) : null}
      </div>

      {wb && sh && fileCats.length > 0 ? (
        <Card title={t('import.row.categories')} subtitle={t('import.row.categoriesHelp')}>
          <ul class="mg-map">
            {fileCats.map((c) => {
              const label = c.name || t('import.row.none');
              const v = pickOf(c.name);
              return (
                <li key={c.name} class="mg-map-row">
                  <div class="mg-map-name">
                    <strong>{label}</strong>
                    {c.byCurrency.map((b) => (
                      <span key={b.currency} class="mg-map-meta">
                        {tn('import.row.catMeta', b.count, { income: money(b.income, b.currency), expense: money(b.expense, b.currency) })}
                      </span>
                    ))}
                  </div>
                  <div class="field">
                    <select aria-label={t('import.row.choiceFor', { name: label })} value={v} onChange={(e) => { setPicks({ ...picks, [c.name]: e.currentTarget.value }); resetOutput(); }}>
                      {choiceOpts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  </div>
                  {v === 'new' && !noExpense(c.name) ? (
                    <div class="field">
                      <input type="text" aria-label={t('import.row.newNameFor', { name: label })} placeholder={t('import.row.newNamePh')} value={newNames[c.name] ?? c.name} onInput={(e) => { setNewNames({ ...newNames, [c.name]: e.currentTarget.value }); resetOutput(); }} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {plan && parsed && parsed.items.length > 0 ? (
        <Card title={t('import.preview')} subtitle={t('import.row.previewNote')} class="mg-table">
          {plan.months.length > 0 ? (
            <Table
              class="mg-import-table"
              empty=""
              columns={[
                { key: 'month', header: t('import.row.col.month') },
                { key: 'cur', header: t('import.row.col.cur') },
                { key: 'count', header: t('import.col.count'), align: 'right' },
                { key: 'income', header: t('rep.col.income'), align: 'right' },
                { key: 'expense', header: t('rep.col.expense'), align: 'right' },
                { key: 'net', header: t('import.row.col.net'), align: 'right' },
              ]}
              rowProps={(i) => ({ key: `${plan.months[i].key}|${plan.months[i].currency}` })}
              rows={plan.months.map((m) => ({
                month: m.key, cur: m.currency, count: m.count,
                income: money(m.income, m.currency), expense: money(m.expense, m.currency), net: money(m.income + m.expense, m.currency),
              }))}
            />
          ) : <p class="note">{t('import.row.nothing')}</p>}
          {totals.length > 0 ? (
            <>
              <h3 class="lbl mg-sub">{t('import.row.totals')}</h3>
              <Table
                class="mg-import-table"
                empty=""
                columns={[
                  { key: 'cur', header: t('import.row.col.cur') },
                  { key: 'count', header: t('import.col.count'), align: 'right' },
                  { key: 'income', header: t('rep.col.income'), align: 'right' },
                  { key: 'expense', header: t('rep.col.expense'), align: 'right' },
                  { key: 'net', header: t('import.row.col.net'), align: 'right' },
                ]}
                rowProps={(i) => ({ key: totals[i][0] })}
                rows={totals.map(([cur, x]) => ({ cur, count: x.count, income: money(x.income, cur), expense: money(x.expense, cur), net: money(x.income + x.expense, cur) }))}
              />
            </>
          ) : null}
          {skippedTotal > 0 ? (
            <p class="note">
              {tn('import.row.skipped', skippedTotal)}{' '}
              {REASONS.filter((r) => skippedBy(r) > 0).map((r) => t(SKIP_KEY[r], { n: skippedBy(r) })).join('; ')}
            </p>
          ) : null}
          {mapSkipped > 0 ? <p class="note">{tn('import.row.mapSkipped', mapSkipped)}</p> : null}
          {curSkipped.length > 0 ? <p class="note" role="status">{tn('import.row.currencySkipped', curSkipped.length, { cur: curSkippedCodes })}</p> : null}
          <div class="mg-actions">
            <Button disabled={busy || recordable === 0 || !ids.includes(tgt)} onClick={() => void commit()}>
              {busy ? t('common.working') : t('import.commit', { n: recordable })}
            </Button>
          </div>
          {progress && busy ? <p role="status">{t('import.progress', { done: progress.done, total: progress.total })}</p> : null}
          {result && !result.failed ? <p class="ok" role="status">{t('import.done', { recorded: result.recorded, existing: result.existing })}</p> : null}
          {result?.failed ? <p class="error" role="alert">{t('import.partial', { recorded: result.recorded, total: result.total })}</p> : null}
        </Card>
      ) : null}
    </>
  );
}
