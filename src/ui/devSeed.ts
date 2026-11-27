// DEV ONLY. Seeds the in-memory remote with a generic demo vault so every screen can be looked at
// (and screenshotted) without a real repository. Imported dynamically from an `import.meta.env.DEV`
// branch in main.tsx, so production builds never contain it.
// URL: `?dev-memory-remote&dev-seed` (signed in as the admin, own-device mode) or
//      `?dev-memory-remote&dev-seed=member` (signed in as the member, shared-computer mode).
import { newId } from '../core/ids';
import type { Currency, Minor } from '../core/money';
import { addDays, periodDays, periodOf, shiftPeriod, todayISO, type Period } from '../core/period';
import { defaultCategories } from '../domain/defaults';
import { pendingRecurring } from '../domain/recurring';
import type { ID } from '../domain/types';
import { MemoryCache } from '../storage/cache';
import { SyncEngine } from '../sync/engine';
import { acceptInvite, createInvite, createSpace, createVault, type Session } from '../vault/vault';
import { getRemoteFactory } from './remoteFactory';
import { go } from './router';
import { chooseMode, startSession } from './store';

/** Throwaway login of both demo users. Dev value only, never a real secret. */
export const DEV_SEED_PW = ['dev', 'seed', 'only'].join('-');
const OWNER = 'dev-owner';
const REPO = 'dev-repo';
const TOKEN = 'dev-token';

const eur = (v: number): Minor => Math.round(v * 100);

type Cats = Record<string, ID>;

/** Writes the default categories into a space; returns name → id. */
async function seedCategories(eng: SyncEngine, spaceId: ID): Promise<Cats> {
  const out: Cats = {};
  for (const c of defaultCategories('en')) {
    const id = newId();
    out[c.name] = id;
    await eng.record(spaceId, { op: 'put', type: 'category', key: id, data: { ...c } });
  }
  return out;
}

/** Date at fraction `f` (0..1) of a period; the current period only up to today. */
function at(p: Period, f: number, today: string): string {
  const len = p.end < today ? periodDays(p) : Math.max(1, periodDays({ key: p.key, start: p.start, end: today }));
  return addDays(p.start, Math.min(len - 1, Math.floor(f * len)));
}

/** The current and the two earlier periods, oldest first. */
function lastPeriods(startDay: number, today: string): Period[] {
  const cur = periodOf(today, startDay);
  return [shiftPeriod(cur, -2, startDay), shiftPeriod(cur, -1, startDay), cur];
}

function engineFor(s: Session): SyncEngine {
  return new SyncEngine({ remote: s.remote, cache: new MemoryCache(), keyring: s.keyring, deviceId: s.deviceId, userId: s.userId, mode: 'trusted' });
}

async function tx(
  eng: SyncEngine, spaceId: ID, by: ID,
  d: { kind: 'expense' | 'income'; date: string; amount: Minor; currency: Currency; categoryId?: ID; note?: string; debtId?: ID; recurringId?: ID; recurringPeriod?: string },
) {
  await eng.record(spaceId, { op: 'put', type: 'tx', key: newId(), data: { ...d, enteredBy: by } });
}

export async function runDevSeed(role: 'admin' | 'member'): Promise<void> {
  const make = getRemoteFactory();
  const remote = make(OWNER, REPO, TOKEN);
  const today = todayISO();
  chooseMode(role === 'admin' ? 'trusted' : 'ephemeral');

  // --- vault, spaces, member
  const v = await createVault({
    remote, owner: OWNER, repo: REPO, token: TOKEN, adminName: 'User A', password: DEV_SEED_PW,
    firstSpace: { name: 'Personal', currency: 'EUR', periodStartDay: 26 },
  });
  const admin = v.session;
  const personal = admin.keyring.spaceIds().find((id) => id !== admin.keyFile.adminSpaceId)!;
  const shared = (await createSpace(admin, { name: 'Shared space', kind: 'shared', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, memberIds: [admin.userId] })).spaceId;
  const second = (await createSpace(admin, { name: 'Second currency', kind: 'personal', currencies: ['EUR', 'TRY'], baseCurrency: 'EUR', periodStartDay: 26, memberIds: [admin.userId] })).spaceId;
  const inv = await createInvite(admin, { displayName: 'User B', spaceIds: [shared] });
  const joined = await acceptInvite(inv.code, inv.secret, DEV_SEED_PW, make);
  const member = joined.session;

  // --- admin data
  const a = engineFor(admin);
  await a.load();
  const pc = await seedCategories(a, personal);
  const sc = await seedCategories(a, shared);
  const xc = await seedCategories(a, second);

  const p26 = lastPeriods(26, today);
  const p1 = lastPeriods(1, today);
  const debtFirst = (sd: number) => p26[0].start.slice(0, 8) + String(sd).padStart(2, '0');

  const carLoan = newId();
  await a.record(personal, {
    op: 'put', type: 'debt', key: carLoan,
    data: { name: 'Car loan', currency: 'EUR', total: eur(6000), installment: eur(500), count: 12, firstDue: debtFirst(10), dueDay: 10 },
  });
  const phonePlan = newId();
  await a.record(second, {
    op: 'put', type: 'debt', key: phonePlan,
    data: { name: 'Phone plan', currency: 'TRY', total: eur(12000), installment: eur(1000), count: 12, firstDue: debtFirst(15), dueDay: 15 },
  });

  const from = p26[0].key;
  const recId: Record<string, ID> = { Rent: newId(), Salary: newId(), Internet: newId() };
  await a.record(personal, { op: 'put', type: 'recurring', key: recId.Rent, data: { name: 'Rent', kind: 'expense', amount: eur(900), currency: 'EUR', categoryId: pc['Rent'], dayOfMonth: 1, fromPeriod: from } });
  await a.record(personal, { op: 'put', type: 'recurring', key: recId.Salary, data: { name: 'Salary', kind: 'income', amount: eur(3000), currency: 'EUR', dayOfMonth: 26, fromPeriod: from } });
  await a.record(shared, { op: 'put', type: 'recurring', key: recId.Internet, data: { name: 'Internet', kind: 'expense', amount: eur(40), currency: 'EUR', categoryId: sc['Bills'], dayOfMonth: 15, fromPeriod: p1[0].key } });
  /** Due date of a recurring template in a period. */
  const dueOf = (spaceId: ID, name: string, p: Period) => pendingRecurring(a.state(spaceId), p).find((r) => r.rec.id === recId[name])!.dueDate;

  // Personal: 3 periods × 8 = 24
  const personalPlan: [number, 'expense' | 'income', number, string, string][] = [
    [0, 'income', 3000, 'Salary', 'Salary'],
    [0.05, 'expense', 900, 'Rent', 'Rent'],
    [0.15, 'expense', 60, 'Groceries', 'Weekly shop'],
    [0.3, 'expense', 500, 'Loans & Installments', 'Car loan'],
    [0.45, 'expense', 45, 'Restaurant & Café', 'Dinner'],
    [0.6, 'expense', 80, 'Groceries', 'Weekly shop'],
    [0.75, 'expense', 30, 'Transport', 'Fuel'],
    [0.9, 'expense', 120, 'Bills', 'Electricity'],
  ];
  // Salary and rent are paid through their recurring templates (linked, on the due date); in the current
  // period only once that date has come, so the dashboard shows them as upcoming until then.
  for (const [i, p] of p26.entries()) {
    for (const [f, kind, amt, cat, note] of personalPlan) {
      const linked = note === 'Salary' || note === 'Rent';
      const due = linked ? dueOf(personal, note, p) : '';
      if (linked && due > today) continue;
      await tx(a, personal, admin.userId, {
        kind, date: linked ? due : at(p, f, today), amount: eur(amt + (cat === 'Groceries' ? i * 10 : 0)), currency: 'EUR', note,
        ...(linked ? { recurringId: recId[note], recurringPeriod: p.key } : {}),
        ...(kind === 'expense' ? { categoryId: pc[cat] } : {}),
        ...(note === 'Car loan' ? { debtId: carLoan } : {}),
      });
    }
  }

  // Second currency: 3 periods × 4 = 12
  for (const [i, p] of p26.entries()) {
    await tx(a, second, admin.userId, { kind: 'income', date: at(p, 0.02, today), amount: eur(500), currency: 'EUR', note: 'Transfer in' });
    await tx(a, second, admin.userId, { kind: 'expense', date: at(p, 0.35, today), amount: eur(1000), currency: 'TRY', categoryId: xc['Loans & Installments'], note: 'Phone plan', debtId: phonePlan });
    await tx(a, second, admin.userId, { kind: 'expense', date: at(p, 0.55, today), amount: eur(1500 + i * 100), currency: 'TRY', categoryId: xc['Groceries'], note: 'Market' });
    await tx(a, second, admin.userId, { kind: 'expense', date: at(p, 0.8, today), amount: eur(20), currency: 'EUR', categoryId: xc['Bills'], note: 'Subscription' });
  }
  await a.record(second, { op: 'put', type: 'exchange', key: newId(), data: { date: at(p26[1], 0.1, today), fromAmount: eur(200), fromCurrency: 'EUR', toAmount: eur(7000), toCurrency: 'TRY', note: 'Exchange', enteredBy: admin.userId } });
  await a.record(second, { op: 'put', type: 'exchange', key: newId(), data: { date: at(p26[2], 0.1, today), fromAmount: eur(100), fromCurrency: 'EUR', toAmount: eur(3600), toCurrency: 'TRY', note: 'Exchange', enteredBy: admin.userId } });

  // Shared space, admin part: 3 periods × 4 = 12, plus a transfer from Personal each period
  for (const [i, p] of p1.entries()) {
    await tx(a, shared, admin.userId, { kind: 'expense', date: at(p, 0.1, today), amount: eur(150 + i * 10), currency: 'EUR', categoryId: sc['Groceries'], note: 'Big shop' });
    // Internet: paid in the earlier periods; the current one is left open (shows as overdue once its day has passed)
    if (i < p1.length - 1) {
      await tx(a, shared, admin.userId, {
        kind: 'expense', date: dueOf(shared, 'Internet', p), amount: eur(40), currency: 'EUR', categoryId: sc['Bills'], note: 'Internet',
        recurringId: recId.Internet, recurringPeriod: p.key,
      });
    }
    await tx(a, shared, admin.userId, { kind: 'expense', date: at(p, 0.6, today), amount: eur(25), currency: 'EUR', categoryId: sc['Cleaning'], note: 'Supplies' });
    await tx(a, shared, admin.userId, { kind: 'expense', date: at(p, 0.85, today), amount: eur(70), currency: 'EUR', categoryId: sc['Entertainment'], note: 'Cinema' });
    const date = at(p, 0.05, today);
    const leg = { transferId: newId(), date, amount: eur(300), currency: 'EUR', note: 'Monthly share', enteredBy: admin.userId };
    await a.record(personal, { op: 'put', type: 'transfer', key: newId(), data: { ...leg, direction: 'out', counterpartSpaceId: shared } });
    await a.record(shared, { op: 'put', type: 'transfer', key: newId(), data: { ...leg, direction: 'in', counterpartSpaceId: personal } });
  }
  await a.syncOnce();
  await a.stopAndWait();

  // --- member data in the shared space: 3 periods × 4 = 12
  const m = engineFor(member);
  await m.load();
  for (const [i, p] of p1.entries()) {
    await tx(m, shared, member.userId, { kind: 'income', date: at(p, 0.02, today), amount: eur(400), currency: 'EUR', note: 'Contribution' });
    await tx(m, shared, member.userId, { kind: 'expense', date: at(p, 0.3, today), amount: eur(60 + i * 5), currency: 'EUR', categoryId: sc['Groceries'], note: 'Weekly shop' });
    await tx(m, shared, member.userId, { kind: 'expense', date: at(p, 0.5, today), amount: eur(35), currency: 'EUR', categoryId: sc['Restaurant & Café'], note: 'Lunch' });
    await tx(m, shared, member.userId, { kind: 'expense', date: at(p, 0.7, today), amount: eur(50), currency: 'EUR', categoryId: sc['Health'], note: 'Pharmacy' });
  }
  await m.syncOnce();
  await m.stopAndWait();

  // --- sign in as the requested user
  if (role === 'admin') await startSession(admin, { loginCode: v.loginCode });
  else await startSession(member);
  go('/dashboard');
  // ids for the screenshot harness (`s/{main}/debts` etc.): only spaces the signed-in user holds
  const ids: Record<string, ID> = role === 'admin' ? { main: personal, fx: second, shared, debt: carLoan } : { main: shared, shared };
  document.documentElement.dataset.devSpaces = JSON.stringify(ids);
  document.documentElement.dataset.devSeed = 'done';
}
