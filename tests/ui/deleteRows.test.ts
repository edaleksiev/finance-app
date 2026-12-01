import { describe, expect, it } from 'vitest';
import { deleteRows } from '../../src/ui/deleteRows';
import { fakeEngine, metaEv, put } from './fake';

const meta = (id: string) => metaEv({ id, name: id, currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, members: [] });
const setup = () =>
  fakeEngine({
    a: [
      meta('a'),
      put('tx', 'x1', { kind: 'expense', date: '2026-11-02', amount: 100, currency: 'USD', enteredBy: 'u' }),
      put('transfer', 'o1', { transferId: 'T', direction: 'out', counterpartSpaceId: 'b', date: '2026-11-03', amount: 50, currency: 'USD', enteredBy: 'u' }),
    ],
    b: [meta('b'), put('transfer', 'i1', { transferId: 'T', direction: 'in', counterpartSpaceId: 'a', date: '2026-11-03', amount: 50, currency: 'USD', enteredBy: 'u' })],
  });
const out = { spaceId: 'a', id: 'o1', kind: 'transfer', counterpartSpaceId: 'b', transferId: 'T' } as const;
const inn = { spaceId: 'b', id: 'i1', kind: 'transfer', counterpartSpaceId: 'a', transferId: 'T' } as const;

describe('deleteRows', () => {
  it('deletes each type and the counterpart leg of a transfer', async () => {
    const { engine, calls } = setup();
    const prog: number[] = [];
    const r = await deleteRows(engine, [{ spaceId: 'a', id: 'x1', kind: 'expense' }, out], (d) => prog.push(d));
    expect(r).toEqual({ deleted: 2, failedAt: null });
    expect(prog).toEqual([1, 2]);
    expect(calls.map((c) => [c.spaceId, c.e.type, c.e.key])).toEqual([['a', 'tx', 'x1'], ['a', 'transfer', 'o1'], ['b', 'transfer', 'i1']]);
  });

  it('both legs listed: each leg is deleted once', async () => {
    const { engine, calls } = setup();
    expect(await deleteRows(engine, [out, inn])).toEqual({ deleted: 2, failedAt: null });
    expect(calls.map((c) => `${c.spaceId}:${c.e.key}`)).toEqual(['a:o1', 'b:i1']);
  });

  it('stops at the first failure and reports its index', async () => {
    const { engine, calls, failAttempts } = setup();
    failAttempts(2);
    const r = await deleteRows(engine, [{ spaceId: 'a', id: 'x1', kind: 'expense' }, out]);
    expect(r).toEqual({ deleted: 1, failedAt: 1 });
    expect(calls.length).toBe(1);
  });
});
