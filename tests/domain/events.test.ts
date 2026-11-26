import { describe, it, expect } from 'vitest';
import { reduce, emptyState } from '../../src/domain/events';
import { defaultCategories } from '../../src/domain/defaults';
import type { Event } from '../../src/domain/types';

let n = 0;
function ev(p: Partial<Event> & Pick<Event, 'op' | 'type' | 'key'>): Event {
  n++;
  return { id: 'E' + String(n).padStart(4, '0'), ts: n, device: 'D1', user: 'U1', ...p };
}
const tx = (extra: Record<string, unknown> = {}) => ({
  id: 'T1', kind: 'expense', date: '2026-01-05', amount: 100, currency: 'USD', enteredBy: 'U1', ...extra,
});

describe('reduce', () => {
  it('empty input gives empty state', () => {
    expect(reduce([])).toEqual(emptyState());
  });

  it('put then patch merges fields', () => {
    const s = reduce([
      ev({ op: 'put', type: 'tx', key: 'T1', data: tx() }),
      ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'hi', amount: 250 } }),
    ]);
    expect(s.tx.T1).toMatchObject({ id: 'T1', note: 'hi', amount: 250, currency: 'USD' });
  });

  it('put sets id from key when missing and replaces entirely', () => {
    const { id: _id, ...noId } = tx({ note: 'old' });
    let s = reduce([ev({ op: 'put', type: 'tx', key: 'T9', data: noId })]);
    expect(s.tx.T9.id).toBe('T9');
    s = reduce([
      ev({ op: 'put', type: 'tx', key: 'T1', data: tx({ note: 'old' }) }),
      ev({ op: 'put', type: 'tx', key: 'T1', data: tx() }),
    ]);
    expect(s.tx.T1.note).toBeUndefined();
  });

  it('patches to different fields from two devices both survive', () => {
    const s = reduce([
      ev({ op: 'put', type: 'tx', key: 'T1', data: tx() }),
      ev({ op: 'patch', type: 'tx', key: 'T1', device: 'D1', data: { note: 'a' } }),
      ev({ op: 'patch', type: 'tx', key: 'T1', device: 'D2', data: { amount: 999 } }),
    ]);
    expect(s.tx.T1).toMatchObject({ note: 'a', amount: 999 });
  });

  it('same field: higher ts wins; equal ts: higher id wins', () => {
    const base = ev({ op: 'put', type: 'tx', key: 'T1', data: tx() });
    const a = { ...ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'late' } }), ts: 500 };
    const b = { ...ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'early' } }), ts: 400 };
    expect(reduce([base, a, b]).tx.T1.note).toBe('late');
    const c = { ...ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'idLow' } }), ts: 600, id: 'A' };
    const d = { ...ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'idHigh' } }), ts: 600, id: 'B' };
    expect(reduce([base, c, d]).tx.T1.note).toBe('idHigh');
    expect(reduce([d, c, base]).tx.T1.note).toBe('idHigh');
  });

  it('patch on never-put key creates the entity', () => {
    const s = reduce([ev({ op: 'patch', type: 'tx', key: 'T5', data: { amount: 5 } })]);
    expect(s.tx.T5).toEqual({ id: 'T5', amount: 5 });
  });

  it('del removes and tombstones: later patch and put ignored', () => {
    const s = reduce([
      ev({ op: 'put', type: 'tx', key: 'T1', data: tx() }),
      ev({ op: 'del', type: 'tx', key: 'T1' }),
      ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'x' } }),
      ev({ op: 'put', type: 'tx', key: 'T1', data: tx() }),
    ]);
    expect(s.tx.T1).toBeUndefined();
    expect('T1' in s.tx).toBe(false);
  });

  it('tombstone is per (type,key)', () => {
    const s = reduce([
      ev({ op: 'del', type: 'tx', key: 'K' }),
      ev({ op: 'put', type: 'debt', key: 'K', data: { name: 'd' } }),
    ]);
    expect(s.debt.K).toBeDefined();
  });

  it('meta is a single entity', () => {
    const s = reduce([
      ev({ op: 'put', type: 'meta', key: 'S1', data: { id: 'S1', name: 'Space 1', kind: 'personal' } }),
      ev({ op: 'patch', type: 'meta', key: 'S1', data: { name: 'Space 2' } }),
    ]);
    expect(s.meta).toMatchObject({ id: 'S1', name: 'Space 2', kind: 'personal' });
  });

  it('duplicate event ids apply once', () => {
    const p = ev({ op: 'put', type: 'tx', key: 'T1', data: tx() });
    const dup = { ...p, data: tx({ note: 'dup' }) };
    expect(Object.keys(reduce([p, p, dup]).tx)).toHaveLength(1);
    expect(reduce([p, dup]).tx.T1.note).toBeUndefined();
  });

  it('does not mutate inputs and state does not alias event data', () => {
    const data = tx();
    const events = [
      ev({ op: 'put', type: 'tx', key: 'T1', data }),
      ev({ op: 'patch', type: 'tx', key: 'T1', data: { note: 'n' } }),
    ];
    const snap = JSON.stringify(events);
    const s = reduce(events);
    expect(JSON.stringify(events)).toBe(snap);
    expect(s.tx.T1).not.toBe(data);
    expect(data).not.toHaveProperty('note');
  });

  it('shuffled order gives identical state (20 shuffles)', () => {
    const events: Event[] = [];
    for (let i = 0; i < 12; i++) {
      events.push({ id: 'X' + i, ts: 1 + (i % 4), device: 'D' + (i % 2), user: 'U1', op: 'put', type: 'tx', key: 'T' + (i % 3), data: tx({ amount: i }) });
      events.push({ id: 'Y' + i, ts: 1 + (i % 5), device: 'D' + (i % 2), user: 'U1', op: 'patch', type: 'tx', key: 'T' + (i % 3), data: { note: 'n' + i } });
    }
    events.push({ id: 'Z1', ts: 3, device: 'D1', user: 'U1', op: 'del', type: 'tx', key: 'T2' });
    const expected = JSON.stringify(reduce(events));
    for (let r = 0; r < 20; r++) {
      const sh = [...events];
      for (let i = sh.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [sh[i], sh[j]] = [sh[j], sh[i]];
      }
      expect(JSON.stringify(reduce(sh))).toBe(expected);
    }
  });
});

describe('reduce rejects malformed events', () => {
  const good = (): Event => ({ id: 'G1', ts: 1, device: 'D', user: 'U', op: 'put', type: 'tx', key: 'T1', data: { amount: 1 } });
  const bad: [string, Partial<Event>][] = [
    ['type __proto__', { type: '__proto__' as never, key: 'polluted' }],
    ['type constructor', { type: 'constructor' as never, key: 'polluted' }],
    ['type unknown', { type: 'nope' as never }],
    ['key __proto__', { key: '__proto__' }],
    ['key constructor', { key: 'constructor' }],
    ['key prototype', { key: 'prototype' }],
    ['key empty', { key: '' }],
    ['key non-string', { key: 5 as never }],
    ['op unknown', { op: 'zap' as never }],
    ['ts NaN', { ts: NaN }],
    ['ts Infinity', { ts: Infinity }],
  ];
  for (const [name, over] of bad) {
    it('ignores ' + name, () => {
      const e = { ...good(), id: 'B1', data: { polluted: 'yes', amount: 9 }, ...over } as Event;
      const s = reduce([good(), e]);
      expect(s).toEqual(reduce([good()]));
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.getPrototypeOf(s.tx)).toBe(Object.prototype);
      expect(Object.getPrototypeOf(Object)).toBe(Function.prototype);
      expect((Object as unknown as Record<string, unknown>).polluted).toBeUndefined();
    });
  }
});

describe('defaultCategories', () => {
  it('has 15 entries in en and tr', () => {
    for (const l of ['en', 'tr'] as const) {
      const c = defaultCategories(l);
      expect(c).toHaveLength(15);
      for (const x of c) {
        expect(x.name).toBeTruthy();
        expect(x.icon).toBeTruthy();
        expect(x.color).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
    expect(defaultCategories('en')[14].name).toBe('Uncategorized');
    expect(defaultCategories('tr')[0].name).toBe('Market');
  });
});
