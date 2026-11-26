import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import readExcelFile from 'read-excel-file/node';
import { exportEncrypted, exportReadable, importReadable } from '../../src/backup/backup';
import { exportExcel } from '../../src/export/excel';
import { periodOf } from '../../src/core/period';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { MemoryCache } from '../../src/storage/cache';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { SyncEngine } from '../../src/sync/engine';
import { createSpace, createVault, setKdfIterationsForTests, type Session } from '../../src/vault/vault';

beforeAll(() => setKdfIterationsForTests(1000));
afterAll(() => setKdfIterationsForTests(PBKDF2_ITERATIONS));

async function setup() {
  const remote = new MemoryRemote();
  const { session } = await createVault({
    remote, owner: 'o', repo: 'r', token: 'tok-1', adminName: 'User A', password: 'admin password 1',
    firstSpace: { name: 'Space 1', currency: 'USD', periodStartDay: 1 },
  });
  const engine = new SyncEngine({ remote, cache: new MemoryCache(), keyring: session.keyring, deviceId: 'DEV1', userId: session.userId, mode: 'ephemeral' });
  await engine.syncOnce();
  const first = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
  return { remote, session, engine, first };
}

async function seed(engine: SyncEngine, id: string, userId: string) {
  const rec = (type: 'category' | 'tx' | 'transfer' | 'exchange' | 'debt' | 'recurring', key: string, data: Record<string, unknown>) =>
    engine.record(id, { op: 'put', type, key, data });
  await rec('category', 'c1', { name: 'Food', icon: 'F', color: '#ff0000' });
  await rec('category', 'c2', { name: 'Fuel', icon: 'G', color: '#00ff00' });
  await rec('tx', 't1', { kind: 'expense', date: '2026-11-02', amount: 3000, currency: 'USD', categoryId: 'c1', note: 'a', enteredBy: userId });
  await rec('tx', 't2', { kind: 'expense', date: '2026-11-05', amount: 1250, currency: 'USD', categoryId: 'c1', enteredBy: userId });
  await rec('tx', 't3', { kind: 'income', date: '2026-11-01', amount: 100000, currency: 'USD', enteredBy: userId });
  await rec('tx', 't4', { kind: 'expense', date: '2026-10-20', amount: 700, currency: 'USD', categoryId: 'c2', enteredBy: userId });
  await rec('transfer', 'x1', { transferId: 'tr1', direction: 'out', counterpartSpaceId: 'other', date: '2026-11-03', amount: 500, currency: 'USD', enteredBy: userId });
  await rec('exchange', 'e1', { date: '2026-11-04', fromAmount: 1000, fromCurrency: 'USD', toAmount: 900, toCurrency: 'EUR', enteredBy: userId });
  await rec('debt', 'd1', { name: 'Debt 1', currency: 'USD', total: 20000, installment: 2000, count: 10, firstDue: '2026-10-20', dueDay: 20 });
  await rec('recurring', 'r1', { name: 'Rent', kind: 'expense', amount: 5000, currency: 'USD', dayOfMonth: 5, fromPeriod: '2026-11' });
}

const tables = (s: ReturnType<SyncEngine['state']>) => ({ category: s.category, tx: s.tx, transfer: s.transfer, exchange: s.exchange, debt: s.debt, recurring: s.recurring });

describe('backup', () => {
  it('readable export -> import into a fresh space gives equal entity tables with new event ids', async () => {
    const { session, engine, first } = await setup();
    await seed(engine, first, session.userId);
    const blob = await exportReadable(session, engine);
    const parsed = JSON.parse(await blob.text());
    expect(Object.keys(parsed.spaces)).toEqual([first]); // the admin space is not exported
    expect(typeof parsed.exportedAt).toBe('string');

    const made = await createSpace(session, { name: 'Space 2', kind: 'personal', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [session.userId] });
    await engine.syncOnce();
    const n = await importReadable(blob, engine, made.spaceId);
    expect(n).toBe(10);
    expect(tables(engine.state(made.spaceId))).toEqual(tables(engine.state(first)));
    expect(engine.state(made.spaceId).meta?.name).toBe('Space 2'); // own meta kept
  });

  it('import refuses malformed files and spaces that already have data', async () => {
    const { session, engine, first } = await setup();
    await seed(engine, first, session.userId);
    const blob = await exportReadable(session, engine);
    await expect(importReadable(new Blob(['{nope']), engine, first)).rejects.toThrow('invalid-backup');
    await expect(importReadable(new Blob(['{"spaces":5}']), engine, first)).rejects.toThrow('invalid-backup');
    await expect(importReadable(new Blob(['{"spaces":{"a":{"tx":{"k":5}}}}']), engine, first)).rejects.toThrow('invalid-backup');
    await expect(importReadable(blob, engine, first)).rejects.toThrow('space-not-empty');
  });

  it('encrypted export holds meta, own key files and event files only, still encrypted', async () => {
    const { remote, session, engine, first } = await setup();
    await seed(engine, first, session.userId);
    await engine.syncOnce();
    const out = JSON.parse(await (await exportEncrypted(session)).text()) as { format: string; version: number; files: Record<string, string> };
    expect(out.format).toBe('finance-encrypted-backup');
    expect(out.version).toBe(1);
    const paths = Object.keys(out.files);
    expect(paths).toContain('meta.json');
    expect(paths).toContain(`keys/${session.userId}.enc`);
    expect(paths.some((p) => p.startsWith(`spaces/${first}/events/`))).toBe(true);
    expect(paths.every((p) => p === 'meta.json' || p.startsWith('keys/') || p.startsWith('spaces/'))).toBe(true);
    expect(Object.values(out.files).join('')).not.toContain('Food');
    const all = (await remote.list()).map((f) => f.path);
    expect(all.length).toBeGreaterThanOrEqual(paths.length);
  });

  it('a member only gets spaces and event files they hold keys for', async () => {
    const { remote, session, engine, first } = await setup();
    await seed(engine, first, session.userId);
    await engine.syncOnce();
    const memberLike = { userId: 'u-member', keyring: { spaceIds: () => ['other-space'] }, keyFile: {}, remote } as unknown as Session;
    const out = JSON.parse(await (await exportEncrypted(memberLike)).text()) as { files: Record<string, string> };
    expect(Object.keys(out.files)).toEqual(['meta.json']);
  });

  it('excel export reads back: summary category total and transaction rows', async () => {
    const { session, engine, first } = await setup();
    await seed(engine, first, session.userId);
    const state = engine.state(first);
    state.meta!.members = [{ userId: session.userId, displayName: 'User A' }];
    const periods = [periodOf('2026-10-15', 1), periodOf('2026-11-15', 1)];
    const blob = await exportExcel(state, periods, 'en');
    const sheets = await readExcelFile(Buffer.from(await blob.arrayBuffer()));
    expect(sheets.map((s) => s.sheet)).toEqual(['Summary', 'Transactions']);
    const summary = sheets[0].data;
    expect(summary[0]).toEqual(['Category', 'Currency', '2026-10', '2026-11']);
    const food = summary.find((r) => r[0] === 'Food')!;
    expect(food[1]).toBe('USD');
    expect(food[2]).toBe(0);
    expect(food[3]).toBe(42.5); // 3000 + 1250 minor units
    expect(summary.find((r) => r[0] === 'Fuel')![2]).toBe(7);
    const tx = sheets[1].data;
    expect(tx[0]).toEqual(['Date', 'Type', 'Category', 'Note', 'Amount', 'Currency', 'Entered by']);
    expect(tx.length).toBe(1 + 4 + 1 + 2);
    expect(tx.some((r) => r[0] === '2026-11-02' && r[1] === 'Expense' && r[2] === 'Food' && r[4] === -30 && r[6] === 'User A')).toBe(true);
  });

  it('excel headers follow the requested language', async () => {
    const { engine, first } = await setup();
    const blob = await exportExcel(engine.state(first), [periodOf('2026-11-15', 1)], 'tr');
    const sheets = await readExcelFile(Buffer.from(await blob.arrayBuffer()));
    expect(sheets.map((s) => s.sheet)).toEqual(['Özet', 'İşlemler']);
    expect(sheets[0].data[0].slice(0, 2)).toEqual(['Kategori', 'Para birimi']);
    expect(sheets[1].data[0][0]).toBe('Tarih');
  });
});
