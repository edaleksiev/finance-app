import writeExcelFile from 'write-excel-file/universal';
import { beforeAll, describe, expect, it } from 'vitest';
import { commitImport, deterministicId, headerDate, frequentAmounts, planImport, readWorkbook, type AmountRule, type ImportMapping, type Workbook } from '../../src/import/excel';
import { emptyState, reduce } from '../../src/domain/events';
import { fakeEngine, metaEv } from '../ui/fake';

const S = 'space-2';
const T = 'space-1';
const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

// header row: label + 4 paydays; block rows 1..3; summary row 4
const SHEET = [
  ['Label', d(2026, 8, 26), d(2026, 9, 26), d(2026, 10, 26), d(2026, 11, 26)],
  ['Row A', 1000, 999.5, 250, 'n/a'],
  ['Row B', 40, 40, 40, 40],
  ['Row C', 0, null, -5, 1000],
  ['Summary', 300, 300, null, 300],
];

let wb: Workbook;
beforeAll(async () => {
  const blob = await writeExcelFile([
    {
      sheet: 'Data',
      data: SHEET.map((r) => r.map((v) => (v instanceof Date ? { value: v, type: Date, format: 'yyyy-mm-dd' } : typeof v === 'number' ? { value: v, type: Number } : v === null ? null : { value: v, type: String }))),
    },
    { sheet: 'Other', data: [[{ value: 'x', type: String }]] },
  ] as never).toBlob();
  wb = await readWorkbook(blob);
});

const mapping: ImportMapping = {
  sheet: 'Data', targetSpaceId: T, headerRow: 0, firstCol: 1, lastCol: 4, headerMeans: 'periodEnd', startDay: 26,
  block: { fromRow: 1, toRow: 3 },
  rows: [{ row: 4, as: 'transferIn', label: 'Contribution', enteredBy: 'u9' }],
};
const rules: AmountRule[] = [
  { amount: 100000, tolerance: 100, action: 'transferOut', counterpartSpaceId: S },
  { amount: 4000, tolerance: 0, action: 'skip' },
];

describe('import planning', () => {
  it('reads all sheets', () => {
    expect(wb.sheets.map((s) => s.name)).toEqual(['Data', 'Other']);
    expect(wb.sheets[0].rows[1][1]).toBe(1000);
  });

  it('periodEnd header: payday 11-26 closes the period dated from 10-26', () => {
    const plan = planImport(wb, mapping, [], 'u1');
    const last = plan.at(-1)!;
    expect(last.periodKey).toBe('2026-11');
    expect(last.date).toBe('2026-10-26');
    expect(last.items.every((i) => i.data.date === '2026-10-26' || i.kind === 'skip')).toBe(true);
    expect(planImport(wb, { ...mapping, headerMeans: 'periodStart' }, [], 'u1').at(-1)!.periodKey).toBe('2026-12');
  });

  it('rule tolerance gives transfers; skip is excluded; non-numeric ignored', () => {
    const plan = planImport(wb, mapping, rules, 'u1');
    const all = plan.flatMap((x) => x.items);
    const out = all.filter((i) => i.kind === 'transferLeg' && i.primary && !i.summary);
    expect(out.map((i) => i.amount).sort((a, b) => a - b)).toEqual([99950, 100000, 100000]);
    expect(out.every((i) => i.spaceId === T && i.data.direction === 'out' && i.data.counterpartSpaceId === S)).toBe(true);
    expect(all.filter((i) => i.kind === 'transferLeg' && !i.primary && !i.summary).every((i) => i.spaceId === S && i.data.direction === 'in')).toBe(true);
    expect(all.filter((i) => i.kind === 'skip')).toHaveLength(4);
    expect(plan.map((x) => x.ignored)).toEqual([1, 0, 1, 1]); // zero, none, negative, text
  });

  it('per-period totals equal block sheet total minus skipped', () => {
    for (const p of planImport(wb, mapping, rules, 'u1')) {
      expect(p.total + p.skipped).toBe(p.sheetTotal);
      const items = p.items.filter((i) => !i.summary && i.primary && i.kind !== 'skip').reduce((s, i) => s + i.amount, 0);
      expect(items).toBe(p.total);
    }
    const p = planImport(wb, mapping, rules, 'u1')[0];
    expect(p.sheetTotal).toBe(100000 + 4000);
    expect(p.skipped).toBe(4000);
  });

  it('summary row: transferIn without counterpart is an income tx noted with the label, attributed to the chosen member', () => {
    const plan = planImport(wb, mapping, [], 'u1');
    const sum = plan[0].items.filter((i) => i.summary);
    expect(sum).toHaveLength(1);
    expect(sum[0].kind).toBe('tx');
    expect(sum[0].data).toMatchObject({ kind: 'income', amount: 30000, note: 'Contribution', enteredBy: 'u9', imported: true });
    expect(plan[0].items.find((i) => !i.summary)!.data.enteredBy).toBe('u1');
    // with a counterpart: two legs
    const two = planImport(wb, { ...mapping, rows: [{ row: 4, as: 'transferIn', label: 'C', counterpartSpaceId: S }] }, [], 'u1')[0].items.filter((i) => i.summary);
    expect(two.map((i) => [i.spaceId, i.data.direction])).toEqual([[T, 'in'], [S, 'out']]);
  });

  it('an income summary row carries no category, an expense one keeps it', () => {
    const items = (as: 'income' | 'expense' | 'transferIn') =>
      planImport(wb, { ...mapping, rows: [{ row: 4, as, label: 'L', categoryId: 'cat1' }] }, [], 'u1')[0].items.filter((i) => i.summary);
    for (const as of ['income', 'transferIn'] as const) expect(items(as)[0].data).not.toHaveProperty('categoryId');
    expect(items('expense')[0].data).toMatchObject({ kind: 'expense', categoryId: 'cat1' });
  });

  it('frequent amounts: in >=3 periods, count then amount desc', () => {
    expect(frequentAmounts(wb, mapping)).toEqual([{ amount: 4000, periods: 4 }]);
  });
});

describe('review fixes', () => {
  it('summary row inside the block range is not also a block item', async () => {
    const m: ImportMapping = { ...mapping, block: { fromRow: 1, toRow: 4 } };
    const plan = planImport(wb, m, [], 'u1');
    for (const p of plan) {
      expect(p.items.filter((i) => i.cell.endsWith('5'))).toHaveLength(p.summaryTotal ? 1 : 0);
      expect(p.items.filter((i) => i.cell.endsWith('5')).every((i) => i.summary)).toBe(true);
    }
    expect(plan[0].sheetTotal).toBe(100000 + 4000);
    expect(plan[0].summaryTotal).toBe(30000);
    const { engine } = fakeEngine({ [T]: [metaEv({ id: T, name: 'S1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 26, members: [] })] });
    await commitImport(engine, plan);
    const incomes = Object.values(engine.state(T).tx).filter((x) => x.kind === 'income');
    expect(incomes).toHaveLength(3);
    expect(incomes.every((x) => x.note === 'Contribution' && x.enteredBy === 'u9')).toBe(true);
    expect(Object.values(engine.state(T).tx).filter((x) => x.kind === 'expense' && x.amount === 30000)).toHaveLength(0);
  });

  it('headerDate treats date-only values near midnight as that day', () => {
    expect(headerDate(new Date(2026, 10, 25, 23, 59, 59, 999))).toBe('2026-11-26');
    expect(headerDate(new Date(2026, 10, 26, 1, 0, 0))).toBe('2026-11-26');
    expect(headerDate(new Date(2026, 10, 26, 0, 0, 0))).toBe('2026-11-26');
  });

  it('different base currencies: only the target leg, as income/expense with a note', () => {
    const cur = (id: string) => (id === S ? 'EUR' : 'USD');
    const plan = planImport(wb, { ...mapping, rows: [{ row: 4, as: 'transferIn', label: 'C', counterpartSpaceId: S }] }, rules, 'u1', cur);
    const all = plan.flatMap((p) => p.items);
    expect(all.some((i) => i.kind === 'transferLeg')).toBe(false);
    expect(all.filter((i) => i.summary).every((i) => i.kind === 'tx' && i.data.kind === 'income' && i.data.note === 'C')).toBe(true);
    const out = all.filter((i) => i.ruleIndex === 0);
    expect(out.every((i) => i.kind === 'tx' && i.data.kind === 'expense' && typeof i.data.note === 'string')).toBe(true);
  });
});

describe('commit', () => {
  const seed = () => ({
    [T]: [metaEv({ id: T, name: 'Space 1', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 26, members: [] })],
    [S]: [metaEv({ id: S, name: 'Space 2', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: [] })],
  });

  it('is deterministic and idempotent on re-commit', async () => {
    expect(await deterministicId('x')).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await deterministicId('x')).toBe(await deterministicId('x'));
    const { engine, calls } = fakeEngine(seed());
    const plan = planImport(wb, mapping, rules, 'u1');
    const progress: number[] = [];
    const r1 = await commitImport(engine, plan, { onProgress: (n) => progress.push(n) });
    expect(r1.failed).toBe(false);
    expect(r1.recorded).toBe(r1.total);
    expect(progress.at(-1)).toBe(r1.total);
    const n = calls.length;
    const r2 = await commitImport(engine, plan);
    expect(r2).toMatchObject({ recorded: 0, existing: r1.total });
    expect(calls).toHaveLength(n);
    const st = engine.state(T);
    expect(Object.values(st.tx).every((x) => x.currency === 'USD' && x.imported)).toBe(true);
    expect(Object.values(engine.state(S).transfer).every((x) => x.currency === 'EUR')).toBe(true);
    // legs of one transfer share the transfer id
    const outs = Object.values(st.transfer);
    expect(Object.values(engine.state(S).transfer).every((x) => outs.some((o) => o.transferId === x.transferId))).toBe(true);
  });

  it('partial failure reports the count and a retry completes without duplicates', async () => {
    const { engine, failAttempts } = fakeEngine(seed());
    failAttempts(4);
    const plan = planImport(wb, mapping, [], 'u1');
    const r1 = await commitImport(engine, plan);
    expect(r1).toMatchObject({ failed: true, recorded: 3 });
    const r2 = await commitImport(engine, plan);
    expect(r2).toMatchObject({ failed: false, existing: 3, recorded: r2.total - 3 });
    expect(Object.keys(engine.state(T).tx)).toHaveLength(r2.total);
  });

  it('does not write legs for spaces without a key', async () => {
    const { engine, calls } = fakeEngine(seed());
    await commitImport(engine, planImport(wb, mapping, rules, 'u1'), { canWrite: (id) => id !== S });
    expect(calls.every((c) => c.spaceId === T)).toBe(true);
  });
});
void emptyState; void reduce;
