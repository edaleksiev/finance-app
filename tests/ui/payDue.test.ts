import { describe, expect, it } from 'vitest';
import { recordPaid } from '../../src/ui/payDue';
import type { DueItem } from '../../src/domain/due';
import { fakeEngine } from './fake';

const item = (kind: 'expense' | 'income'): DueItem =>
  ({
    key: 'k', spaceId: 's1', date: '2026-11-10', periodKey: '2026-11',
    recurring: { id: 'r1', name: 'Item', kind, amount: 1000, currency: 'USD', categoryId: 'c1', dayOfMonth: 10, fromPeriod: '2026-11' },
  }) as unknown as DueItem;

describe('recordPaid categories', () => {
  it('an expense keeps the template category', async () => {
    const { engine, calls } = fakeEngine({ s1: [] });
    await recordPaid(engine, item('expense'), '2026-11-10', 'u1');
    expect((calls[0].e as { data: Record<string, unknown> }).data).toMatchObject({ kind: 'expense', categoryId: 'c1' });
  });

  it('an income is recorded without a category, even if the template still has one', async () => {
    const { engine, calls } = fakeEngine({ s1: [] });
    await recordPaid(engine, item('income'), '2026-11-10', 'u1');
    const d = (calls[0].e as { data: Record<string, unknown> }).data;
    expect(d.kind).toBe('income');
    expect(d).not.toHaveProperty('categoryId');
  });
});
