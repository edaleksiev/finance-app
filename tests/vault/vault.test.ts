import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { MemoryCache } from '../../src/storage/cache';
import { RemoteError, type RemoteStore } from '../../src/storage/remote';
import { DecryptError, exportKey, generateKey, open } from '../../src/crypto/aead';
import { sealTo } from '../../src/crypto/ecdh';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { fromB64url } from '../../src/core/b64';
import { SyncEngine } from '../../src/sync/engine';
import {
  acceptInvite,
  changePassword,
  createInvite,
  createSpace,
  createVault,
  setKdfIterationsForTests,
  syncGrants,
  unlock,
  unlockWithNewToken,
  unlockWithRecovery,
  updateToken,
  type RemoteFactory,
  type Session,
} from '../../src/vault/vault';
import { decodeInvite, decodeLoginCode, encodeInvite, encodeLoginCode, normalizeSecret } from '../../src/vault/codes';

const TOKEN = 'test-token-0001';
const OWNER = 'owner1';
const REPO = 'repo1';
const ADMIN_PW = 'admin password 1';
const MEMBER_PW = 'member password 1';

beforeAll(() => setKdfIterationsForTests(1000));
afterAll(() => setKdfIterationsForTests(PBKDF2_ITERATIONS));
afterEach(() => vi.useRealTimers());

function factory(remote: RemoteStore, seen: string[] = []): RemoteFactory {
  return (o, r, t) => {
    expect(o).toBe(OWNER);
    expect(r).toBe(REPO);
    seen.push(t);
    return remote;
  };
}

async function setup(remote = new MemoryRemote()) {
  const res = await createVault({
    remote,
    owner: OWNER,
    repo: REPO,
    token: TOKEN,
    adminName: 'User A',
    password: ADMIN_PW,
    firstSpace: { name: 'Space 1', currency: 'USD', periodStartDay: 26 },
  });
  return { remote, ...res };
}

async function dump(remote: RemoteStore): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of await remote.list()) out[f.path] = (await remote.read(f.path))!.text;
  return out;
}

async function stateOf(s: Session, spaceId: string) {
  const eng = new SyncEngine({
    remote: s.remote,
    cache: new MemoryCache(),
    keyring: s.keyring,
    deviceId: 'TESTDEV',
    userId: s.userId,
    mode: 'ephemeral',
  });
  await eng.syncOnce();
  return { eng, state: eng.state(spaceId) };
}

/** Full scenario shared by several tests: admin + member with a shared and a personal space. */
async function family() {
  const base = await setup();
  const admin = base.session;
  const adminPersonal = Object.keys(admin.keyFile.spaces).find((id) => id !== admin.keyFile.adminSpaceId)!;
  const shared = (await createSpace(admin, {
    name: 'Space 2', kind: 'shared', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [admin.userId],
  })).spaceId;
  const personalB = (await createSpace(admin, {
    name: 'Space 3', kind: 'personal', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [],
  })).spaceId;
  const inv = await createInvite(admin, { displayName: 'User B', spaceIds: [shared, personalB] });
  const acc = await acceptInvite(inv.code, inv.secret, MEMBER_PW, factory(base.remote));
  return { ...base, admin, adminPersonal, shared, personalB, inv, member: acc.session, memberCode: acc.loginCode };
}

describe('createVault / unlock', () => {
  it('sets up an admin that can unlock with the login code', async () => {
    const { remote, session, loginCode, recoveryPhrase } = await setup();
    expect(session.role).toBe('admin');
    expect(recoveryPhrase.split(' ')).toHaveLength(24);
    const files = Object.keys(await dump(remote));
    expect(files).toContain('meta.json');
    expect(files).toContain(`keys/${session.userId}.enc`);
    expect(files).toContain(`keys/${session.userId}.recovery.enc`);

    const seen: string[] = [];
    const s2 = await unlock(loginCode, ADMIN_PW, factory(remote, seen));
    expect(seen).toEqual([TOKEN]);
    expect(s2.userId).toBe(session.userId);
    expect(s2.displayName).toBe('User A');
    expect(s2.keyring.spaceIds().sort()).toEqual(session.keyring.spaceIds().sort());
    expect(s2.keyring.spaceIds()).toHaveLength(2);

    const adminSpace = s2.keyFile.adminSpaceId!;
    const personal = s2.keyring.spaceIds().find((id) => id !== adminSpace)!;
    const { state: a } = await stateOf(s2, adminSpace);
    expect(a.meta?.kind).toBe('admin');
    expect(a.user[s2.userId]).toMatchObject({ displayName: 'User A', role: 'admin' });
    const { state: p } = await stateOf(s2, personal);
    expect(p.meta).toMatchObject({ name: 'Space 1', kind: 'personal', baseCurrency: 'USD', periodStartDay: 26 });
    expect(p.meta?.members).toEqual([{ userId: s2.userId, displayName: 'User A' }]);
    const meta = JSON.parse((await remote.read('meta.json'))!.text);
    expect(meta.schema).toBe(1);
    expect(meta.users[s2.userId].iter).toBe(1000);
  });

  it('wrong password → DecryptError', async () => {
    const { remote, loginCode } = await setup();
    await expect(unlock(loginCode, 'nope', factory(remote))).rejects.toBeInstanceOf(DecryptError);
  });

  it('a key file moved to another path does not open (AAD)', async () => {
    const { remote, session, loginCode } = await setup();
    const c = decodeLoginCode(loginCode);
    const fake = 'FAKEUSER0000000000000000AB';
    const meta = (await remote.read('meta.json'))!;
    const m = JSON.parse(meta.text);
    m.users[fake] = m.users[session.userId];
    await remote.write('meta.json', JSON.stringify(m), meta.sha);
    await remote.write(`keys/${fake}.enc`, (await remote.read(`keys/${session.userId}.enc`))!.text);
    const forged = encodeLoginCode({ ...c, u: fake });
    await expect(unlock(forged, ADMIN_PW, factory(remote))).rejects.toBeInstanceOf(DecryptError);
  });

  it('refuses a public repo before writing anything', async () => {
    const remote = new MemoryRemote({ isPrivate: false });
    const writes = vi.spyOn(remote, 'write');
    const err = await setup(remote).catch((e) => e);
    expect(err).toBeInstanceOf(RemoteError);
    expect(err.code).toBe('public-repo');
    expect(writes).not.toHaveBeenCalled();
  });

  it('refuses when a vault already exists', async () => {
    const { remote } = await setup();
    await expect(setup(remote)).rejects.toThrow('vault-exists');
  });

  it('malformed login code → invalid-code', async () => {
    const { remote, session } = await setup();
    for (const bad of ['', 'garbage', 'L1.', 'L1.!!!', 'I1.e30', 'L1.e30']) {
      await expect(unlock(bad, ADMIN_PW, factory(remote))).rejects.toThrow('invalid-code');
    }
    expect(session).toBeTruthy();
  });

  it('weak-kdf: login code or meta.json below the current iteration count', async () => {
    const { remote, session, loginCode } = await setup();
    setKdfIterationsForTests(2000);
    try {
      await expect(unlock(loginCode, ADMIN_PW, factory(remote))).rejects.toThrow('weak-kdf');
    } finally {
      setKdfIterationsForTests(1000);
    }
    const meta = (await remote.read('meta.json'))!;
    const m = JSON.parse(meta.text);
    m.users[session.userId].iter = 500;
    await remote.write('meta.json', JSON.stringify(m), meta.sha);
    await expect(unlock(loginCode, ADMIN_PW, factory(remote))).rejects.toThrow('weak-kdf');
  });

  it('recovery phrase restores the admin, including spaces created later', async () => {
    const { remote, session, recoveryPhrase } = await setup();
    const later = (await createSpace(session, {
      name: 'Space 9', kind: 'personal', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [],
    })).spaceId;
    const seen: string[] = [];
    const r = await unlockWithRecovery({ phrase: recoveryPhrase, owner: OWNER, repo: REPO, token: 'token-2' }, factory(remote, seen));
    expect(seen).toEqual(['token-2']);
    expect(r.userId).toBe(session.userId);
    expect(r.role).toBe('admin');
    expect(r.keyring.spaceIds().sort()).toEqual([...session.keyring.spaceIds()].sort());
    expect(r.keyring.key(later)).toBeTruthy();
    // after recovery the admin sets a new password and can log in with it
    const code = await changePassword(r, 'new admin pw');
    const s3 = await unlock(code, 'new admin pw', factory(remote));
    expect(s3.keyFile.token).toBe('token-2');
    expect(s3.keyring.key(later)).toBeTruthy();
  });

  it('recovery phrase typed with Turkish casing (İ, ı) restores the admin and keeps the recovery key', async () => {
    const { remote, session, recoveryPhrase } = await setup();
    const typed = recoveryPhrase.toLocaleUpperCase('tr-TR').replace(/^(\S)/, (c) => c).replace(/I/g, '\u0131');
    const r = await unlockWithRecovery({ phrase: '  ' + typed + ' ', owner: OWNER, repo: REPO, token: TOKEN }, factory(remote));
    expect(r.userId).toBe(session.userId);
    expect(r.keyFile.recovery).toBe(session.keyFile.recovery);
  });

  it('wrong recovery phrase fails', async () => {
    const { remote } = await setup();
    const other = await setup(new MemoryRemote());
    await expect(
      unlockWithRecovery({ phrase: other.recoveryPhrase, owner: OWNER, repo: REPO, token: TOKEN }, factory(remote)),
    ).rejects.toBeInstanceOf(DecryptError);
  });
});

describe('spaces, invites and grants', () => {
  it('member gets exactly the invited spaces, not the admin personal space', async () => {
    const f = await family();
    expect(f.member.role).toBe('member');
    expect(f.member.displayName).toBe('User B');
    expect(f.member.keyring.spaceIds().sort()).toEqual([f.shared, f.personalB].sort());
    expect(f.member.keyFile.adminSpaceId).toBeUndefined();

    // the member cannot open the admin's personal space files with any key it holds
    const files = await dump(f.remote);
    const adminFile = Object.keys(files).find((p) => p.startsWith(`spaces/${f.adminPersonal}/`))!;
    expect(adminFile).toBeTruthy();
    for (const id of f.member.keyring.spaceIds()) {
      await expect(open(f.member.keyring.key(id)!, JSON.parse(files[adminFile]), adminFile)).rejects.toBeInstanceOf(DecryptError);
    }

    // the member logs in again with its own code
    const again = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(again.keyring.spaceIds().sort()).toEqual([f.shared, f.personalB].sort());

    // admin-space records
    const { state } = await stateOf(f.admin, f.admin.keyFile.adminSpaceId!);
    expect(state.user[f.inv.userId]).toMatchObject({ displayName: 'User B', role: 'member' });
    expect(state.user[f.inv.userId].spaceIds.sort()).toEqual([f.shared, f.personalB].sort());
    expect(Object.values(state.invite)).toHaveLength(1);
    const { state: sh } = await stateOf(f.member, f.shared);
    expect(sh.meta?.members).toEqual([
      { userId: f.admin.userId, displayName: 'User A' },
      { userId: f.inv.userId, displayName: 'User B' },
    ]);
    // marker consumed
    expect(files[`invites/${decodeInvite(f.inv.code).id}.json`]).toBeUndefined();
  });

  it('a space created later reaches the member through a grant, which is then removed', async () => {
    const f = await family();
    const s4 = (await createSpace(f.admin, {
      name: 'Space 4', kind: 'shared', currencies: ['USD', 'EUR'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [f.admin.userId, f.inv.userId],
    })).spaceId;
    const grant = `grants/${f.inv.userId}/${s4}.enc`;
    expect(await f.remote.read(grant)).not.toBeNull();
    expect(f.admin.keyring.key(s4)).toBeTruthy();

    const m2 = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(m2.keyring.key(s4)).toBeTruthy();
    expect(await f.remote.read(grant)).toBeNull();
    // persisted in the key file: next unlock still has it without a grant
    const m3 = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(m3.keyring.spaceIds().sort()).toEqual([f.shared, f.personalB, s4].sort());
    const { state } = await stateOf(m3, s4);
    expect(state.meta?.name).toBe('Space 4');
    // admin still has every key after a fresh unlock
    const a2 = await unlock(f.loginCode, ADMIN_PW, factory(f.remote));
    expect(a2.keyring.key(s4)).toBeTruthy();
    const { state: adm } = await stateOf(a2, a2.keyFile.adminSpaceId!);
    expect(adm.user[f.inv.userId].spaceIds).toContain(s4);
  });

  it('only the admin can create spaces and invites', async () => {
    const f = await family();
    await expect(
      createSpace(f.member, { name: 'X', kind: 'personal', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [] }),
    ).rejects.toThrow('admin-only');
    await expect(createInvite(f.member, { displayName: 'X', spaceIds: [f.shared] })).rejects.toThrow('admin-only');
  });

  it('invite reuse → invite-used', async () => {
    const f = await family();
    await expect(acceptInvite(f.inv.code, f.inv.secret, 'pw', factory(f.remote))).rejects.toThrow('invite-used');
  });

  it('expired invite → invite-expired', async () => {
    const { remote, session } = await setup();
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = await createInvite(session, { displayName: 'User B', spaceIds: [personal], ttlHours: 1 });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await expect(acceptInvite(inv.code, inv.secret, 'pw', factory(remote))).rejects.toThrow('invite-expired');
  });

  it('expired marker → invite-expired even if the payload is still valid', async () => {
    const { remote, session } = await setup();
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = await createInvite(session, { displayName: 'User B', spaceIds: [personal] });
    const path = `invites/${decodeInvite(inv.code).id}.json`;
    const m = (await remote.read(path))!;
    expect(Object.keys(JSON.parse(m.text))).toEqual(['expiresAt']);
    await remote.write(path, JSON.stringify({ expiresAt: new Date(Date.now() - 1000).toISOString() }), m.sha);
    await expect(acceptInvite(inv.code, inv.secret, 'pw', factory(remote))).rejects.toThrow('invite-expired');
  });

  it('wrong secret → DecryptError; malformed invite code → invalid-code', async () => {
    const { remote, session } = await setup();
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = await createInvite(session, { displayName: 'User B', spaceIds: [personal] });
    const wrong = inv.secret[0] === 'A' ? 'B' + inv.secret.slice(1) : 'A' + inv.secret.slice(1);
    await expect(acceptInvite(inv.code, wrong, 'pw', factory(remote))).rejects.toBeInstanceOf(DecryptError);
    await expect(acceptInvite('I1.zzz', inv.secret, 'pw', factory(remote))).rejects.toThrow('invalid-code');
    await expect(acceptInvite(session.keyFile.token, inv.secret, 'pw', factory(remote))).rejects.toThrow('invalid-code');
  });

  it('secret input is normalized: case, hyphen, spaces, O→0, I/L→1', async () => {
    expect(normalizeSecret('abcde-fghjk')).toBe('ABCDEFGHJK');
    expect(normalizeSecret('ABCDEFGHJK')).toBe('ABCDEFGHJK');
    expect(normalizeSecret(' o1il0-ABCDE ')).toBe('01110ABCDE');
    expect(normalizeSecret('ABCDE-FGHJ')).toBeNull();
    expect(normalizeSecret('ABCDE-FGHJU')).toBeNull();

    const { remote, session } = await setup();
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = await createInvite(session, { displayName: 'User B', spaceIds: [personal] });
    expect(inv.secret).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    const messy = inv.secret.replace('-', '').toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l');
    const acc = await acceptInvite(inv.code, messy, 'pw', factory(remote));
    expect(acc.session.keyring.spaceIds()).toEqual([personal]);
  });

  it('reset invite: new password works, old one fails, data still readable', async () => {
    const f = await family();
    // member writes something into the shared space
    const { eng } = await stateOf(f.member, f.shared);
    await eng.record(f.shared, { op: 'put', type: 'category', key: 'C1', data: { name: 'Cat 1', icon: 'x', color: '#000' } });
    expect((await eng.syncOnce()).pending).toBe(0);

    // a grant pins the member's current public key
    const s4 = (await createSpace(f.admin, { name: 'Space 4', kind: 'shared', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [f.inv.userId] })).spaceId;
    const pin1 = (await stateOf(f.admin, f.admin.keyFile.adminSpaceId!)).state.user[f.inv.userId].pubPin;
    expect(typeof pin1).toBe('string');

    const reset = await createInvite(f.admin, { userId: f.inv.userId, displayName: 'User B' });
    expect(reset.userId).toBe(f.inv.userId);
    expect((await stateOf(f.admin, f.admin.keyFile.adminSpaceId!)).state.user[f.inv.userId].pubPin).toBeFalsy();
    const acc = await acceptInvite(reset.code, reset.secret, 'member password 2', factory(f.remote));
    expect(acc.session.userId).toBe(f.inv.userId);
    expect(acc.session.keyring.spaceIds().sort()).toEqual([f.shared, f.personalB, s4].sort());

    await expect(unlock(f.memberCode, MEMBER_PW, factory(f.remote))).rejects.toBeInstanceOf(DecryptError);
    const m2 = await unlock(acc.loginCode, 'member password 2', factory(f.remote));
    const { state } = await stateOf(m2, f.shared);
    expect(state.category.C1).toMatchObject({ name: 'Cat 1' });
    // the admin created a grant later: it is sealed to the NEW public key and opens
    const s5 = (await createSpace(f.admin, {
      name: 'Space 5', kind: 'shared', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [f.inv.userId],
    })).spaceId;
    const m3 = await unlock(acc.loginCode, 'member password 2', factory(f.remote));
    expect(m3.keyring.key(s5)).toBeTruthy();
    const pin2 = (await stateOf(f.admin, f.admin.keyFile.adminSpaceId!)).state.user[f.inv.userId].pubPin;
    expect(typeof pin2).toBe('string');
    expect(pin2).not.toBe(pin1);
  });

  it('the admin cannot reset itself through an invite', async () => {
    const { session } = await setup();
    await expect(createInvite(session, { userId: session.userId, displayName: 'User A' })).rejects.toThrow();
  });
});

describe('password, token, meta.json', () => {
  it('changePassword: old login fails, new login works', async () => {
    const { remote, session, loginCode } = await setup();
    const code = await changePassword(session, 'pw 2');
    await expect(unlock(loginCode, ADMIN_PW, factory(remote))).rejects.toBeInstanceOf(DecryptError);
    const s2 = await unlock(code, 'pw 2', factory(remote));
    expect(s2.keyring.spaceIds()).toHaveLength(2);
    // admin space keys still recoverable after the change
    expect(s2.keyFile.adminSpaceId).toBe(session.keyFile.adminSpaceId);
  });

  it('updateToken rewrites the key file and returns a code carrying the new token', async () => {
    const { remote, session } = await setup();
    const code = await updateToken(session, 'token-3');
    const seen: string[] = [];
    const s2 = await unlock(code, ADMIN_PW, factory(remote, seen));
    expect(seen).toEqual(['token-3']);
    expect(s2.keyFile.token).toBe('token-3');
  });

  it('meta.json writes retry on a conflicting concurrent write', async () => {
    const inner = new MemoryRemote();
    let injected = 0;
    const racy: RemoteStore = {
      list: () => inner.list(),
      read: (p) => inner.read(p),
      remove: (p, s) => inner.remove(p, s),
      info: () => inner.info(),
      async write(p, text, sha) {
        if (p === 'meta.json' && sha !== undefined && injected < 2) {
          injected++;
          // another device updates meta.json between our read and our write
          const cur = (await inner.read(p))!;
          const m = JSON.parse(cur.text);
          m.users['OTHER' + injected] = { salt: 'AAAAAAAAAAAAAAAAAAAAAA', iter: 1000, pub: { kty: 'EC' } };
          await inner.write(p, JSON.stringify(m), cur.sha);
        }
        return inner.write(p, text, sha);
      },
    };
    const { session } = await setup(racy as MemoryRemote);
    const code = await changePassword(session, 'pw 3');
    expect(injected).toBe(2);
    const m = JSON.parse((await inner.read('meta.json'))!.text);
    expect(Object.keys(m.users).sort()).toEqual(['OTHER1', 'OTHER2', session.userId].sort());
    const s2 = await unlock(code, 'pw 3', factory(inner));
    expect(s2.userId).toBe(session.userId);
  });

  it('meta.json conflict retries are bounded', async () => {
    const inner = new MemoryRemote();
    const { session, loginCode } = await setup(inner);
    const orig = inner.write.bind(inner);
    vi.spyOn(inner, 'write').mockImplementation(async (p, t, s) => {
      if (p === 'meta.json') throw new RemoteError('conflict');
      return orig(p, t, s);
    });
    const err = await changePassword(session, 'pw 4').catch((e) => e);
    expect(err).toBeInstanceOf(RemoteError);
    expect(err.code).toBe('conflict');
    const metaWrites = (inner.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter((c) => c[0] === 'meta.json');
    expect(metaWrites).toHaveLength(4);
    // nothing else changed: the old login still works
    vi.restoreAllMocks();
    const s2 = await unlock(loginCode, ADMIN_PW, factory(inner));
    expect(s2.userId).toBe(session.userId);
  });
});

describe('no plaintext on the remote', () => {
  it('names, tokens and space names never appear in remote files or codes', async () => {
    const f = await family();
    await createSpace(f.admin, {
      name: 'Space 4', kind: 'shared', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [f.inv.userId],
    });
    const reset = await createInvite(f.admin, { userId: f.inv.userId, displayName: 'User B' });
    const all = JSON.stringify(await dump(f.remote));
    const codes = [f.loginCode, f.memberCode, f.inv.code, reset.code];
    const decoded = codes.map((c) => new TextDecoder().decode(fromB64url(c.slice(3))));
    for (const needle of ['User A', 'User B', 'Space 1', 'Space 2', 'Space 3', 'Space 4', TOKEN, ADMIN_PW, MEMBER_PW, f.inv.secret, f.inv.secret.replace('-', '')]) {
      expect(all).not.toContain(needle);
      for (const d of decoded) expect(d).not.toContain(needle);
    }
    // invite markers carry only an expiry
    for (const [p, text] of Object.entries(await dump(f.remote))) {
      if (p.startsWith('invites/')) expect(Object.keys(JSON.parse(text))).toEqual(['expiresAt']);
    }
  });
});

const SPACE = (name: string, memberIds: string[]) => ({
  name, kind: 'shared' as const, currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds,
});

describe('review fixes', () => {
  it('a public key swapped in meta.json never receives grants (unpinned and pinned)', async () => {
    const f = await family();
    const M1 = f.inv.userId;
    const spaceC = (await createSpace(f.admin, SPACE('Space 6', []))).spaceId;
    const invC = await createInvite(f.admin, { displayName: 'User C', spaceIds: [spaceC] });
    const accC = await acceptInvite(invC.code, invC.secret, 'pw c', factory(f.remote));
    const M2 = invC.userId;
    const genuine = JSON.parse((await f.remote.read('meta.json'))!.text).users[M1];
    const setEntry = async (entry: unknown) => {
      const cur = (await f.remote.read('meta.json'))!;
      const m = JSON.parse(cur.text);
      m.users[M1] = entry;
      await f.remote.write('meta.json', JSON.stringify(m), cur.sha);
    };
    const m2Entry = JSON.parse((await f.remote.read('meta.json'))!.text).users[M2];

    // not pinned yet: the mac does not verify with M1's invite mac key → pending, no grant
    await setEntry(m2Entry);
    const r1 = await createSpace(f.admin, SPACE('Space 7', [M1]));
    expect(r1.pendingMembers).toEqual([M1]);
    expect(await f.remote.read(`grants/${M1}/${r1.spaceId}.enc`)).toBeNull();
    expect(await syncGrants(f.admin)).toEqual({ granted: [], pending: [M1], mismatched: [] });

    // genuine entry back: the admin verifies, pins and grants
    await setEntry(genuine);
    expect(await syncGrants(f.admin)).toEqual({ granted: [M1], pending: [], mismatched: [] });
    const m1 = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(m1.keyring.key(r1.spaceId)).toBeTruthy();
    expect(typeof (await stateOf(f.admin, f.admin.keyFile.adminSpaceId!)).state.user[M1].pubPin).toBe('string');

    // pinned: a swapped key is refused as a mismatch
    await setEntry(m2Entry);
    const r2 = await createSpace(f.admin, SPACE('Space 8', [M1]));
    expect(r2.mismatchedMembers).toEqual([M1]);
    expect(r2.pendingMembers).toEqual([]);
    expect(await f.remote.read(`grants/${M1}/${r2.spaceId}.enc`)).toBeNull();

    // M2 cannot open either space
    const m2 = await unlock(accC.loginCode, 'pw c', factory(f.remote));
    expect(m2.keyring.key(r1.spaceId)).toBeUndefined();
    expect(m2.keyring.key(r2.spaceId)).toBeUndefined();
    const files = await dump(f.remote);
    const r2File = Object.keys(files).find((p) => p.startsWith(`spaces/${r2.spaceId}/`))!;
    for (const id of m2.keyring.spaceIds()) {
      await expect(open(m2.keyring.key(id)!, JSON.parse(files[r2File]), r2File)).rejects.toBeInstanceOf(DecryptError);
    }
  });

  it('a space created before acceptance reaches the member after the admin next unlocks', async () => {
    const { remote, session, loginCode } = await setup();
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = await createInvite(session, { displayName: 'User B', spaceIds: [personal] });
    const r = await createSpace(session, SPACE('Space 2', [inv.userId]));
    expect(r.pendingMembers).toEqual([inv.userId]);
    const acc = await acceptInvite(inv.code, inv.secret, 'pw', factory(remote));
    expect(acc.session.keyring.key(r.spaceId)).toBeUndefined();

    await unlock(loginCode, ADMIN_PW, factory(remote)); // admin unlock syncs grants
    expect(await remote.read(`grants/${inv.userId}/${r.spaceId}.enc`)).not.toBeNull();
    const m = await unlock(acc.loginCode, 'pw', factory(remote));
    expect(m.keyring.spaceIds().sort()).toEqual([personal, r.spaceId].sort());
    expect(await syncGrants(session)).toEqual({ granted: [], pending: [], mismatched: [] });
  });

  it('a stale admin session cannot overwrite a key file changed elsewhere', async () => {
    const { remote, session, loginCode } = await setup();
    const b = await unlock(loginCode, ADMIN_PW, factory(remote));
    const code2 = await changePassword(session, 'pw new');
    await expect(createSpace(b, SPACE('Space 2', []))).rejects.toThrow('stale-session');
    const metaBefore = (await remote.read('meta.json'))!.text;
    await expect(changePassword(b, 'pw other')).rejects.toThrow('stale-session');
    expect((await remote.read('meta.json'))!.text).toBe(metaBefore); // refused before touching meta.json
    await expect(updateToken(b, 'token-x')).rejects.toThrow('stale-session');
    const s3 = await unlock(code2, 'pw new', factory(remote));
    expect(s3.keyFile.token).toBe(TOKEN);
    await expect(unlock(loginCode, ADMIN_PW, factory(remote))).rejects.toBeInstanceOf(DecryptError);
  });

  it('a stale member session after a reset cannot restore the old password', async () => {
    const f = await family();
    const reset = await createInvite(f.admin, { userId: f.inv.userId, displayName: 'User B' });
    const acc = await acceptInvite(reset.code, reset.secret, 'member password 2', factory(f.remote));
    await expect(changePassword(f.member, 'pw other')).rejects.toThrow('stale-session');
    await expect(updateToken(f.member, 'token-x')).rejects.toThrow('stale-session');
    await expect(unlock(f.memberCode, MEMBER_PW, factory(f.remote))).rejects.toBeInstanceOf(DecryptError);
    const m = await unlock(acc.loginCode, 'member password 2', factory(f.remote));
    expect(m.keyring.spaceIds().sort()).toEqual([f.shared, f.personalB].sort());
  });

  it('login code iterations above 10x the default → invalid-code', async () => {
    const { loginCode } = await setup();
    const c = decodeLoginCode(loginCode);
    expect(() => decodeLoginCode(encodeLoginCode({ ...c, i: 10 * PBKDF2_ITERATIONS }))).not.toThrow();
    expect(() => decodeLoginCode(encodeLoginCode({ ...c, i: 10 * PBKDF2_ITERATIONS + 1 }))).toThrow('invalid-code');
  });

  it('owner/repo "." / ".." / leading dot → invalid-code', async () => {
    const { session, loginCode } = await setup();
    const c = decodeLoginCode(loginCode);
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = decodeInvite((await createInvite(session, { displayName: 'User B', spaceIds: [personal] })).code);
    for (const bad of ['.', '..', '.hidden']) {
      expect(() => decodeLoginCode(encodeLoginCode({ ...c, o: bad }))).toThrow('invalid-code');
      expect(() => decodeLoginCode(encodeLoginCode({ ...c, r: bad }))).toThrow('invalid-code');
      expect(() => decodeInvite(encodeInvite({ ...inv, o: bad }))).toThrow('invalid-code');
      expect(() => decodeInvite(encodeInvite({ ...inv, r: bad }))).toThrow('invalid-code');
    }
    expect(() => decodeLoginCode(encodeLoginCode({ ...c, r: 'my.repo' }))).not.toThrow();
  });

  it('acceptInvite claims the marker before writing anything', async () => {
    const inner = new MemoryRemote();
    const { session } = await setup(inner);
    const personal = session.keyring.spaceIds().find((id) => id !== session.keyFile.adminSpaceId)!;
    const inv = await createInvite(session, { displayName: 'User B', spaceIds: [personal] });
    const log: string[] = [];
    let failKeys = true;
    const logged: RemoteStore = {
      list: () => inner.list(),
      read: (p) => inner.read(p),
      info: () => inner.info(),
      async remove(p, sha) {
        log.push('remove ' + p);
        return inner.remove(p, sha);
      },
      async write(p, t, sha) {
        log.push('write ' + p);
        if (failKeys && p.startsWith('keys/')) throw new RemoteError('offline');
        return inner.write(p, t, sha);
      },
    };
    await expect(acceptInvite(inv.code, inv.secret, 'pw', factory(logged))).rejects.toBeInstanceOf(RemoteError);
    expect(log[0]).toMatch(/^remove invites\//);
    expect(log.slice(1).every((l) => l.startsWith('write keys/'))).toBe(true);
    failKeys = false;
    await expect(acceptInvite(inv.code, inv.secret, 'pw', factory(logged))).rejects.toThrow('invite-used');
  });

  it('a newer invite for the same user invalidates earlier unaccepted ones', async () => {
    const f = await family();
    const r1 = await createInvite(f.admin, { userId: f.inv.userId, displayName: 'User B' });
    const r2 = await createInvite(f.admin, { userId: f.inv.userId, displayName: 'User B' });
    await expect(acceptInvite(r1.code, r1.secret, 'pw 1', factory(f.remote))).rejects.toThrow('invite-used');
    const acc = await acceptInvite(r2.code, r2.secret, 'pw 2', factory(f.remote));
    expect(acc.session.userId).toBe(f.inv.userId);
  });
});

describe('signed grants', () => {
  async function forge(f: Awaited<ReturnType<typeof family>>, victim: string, spaceId: string, extra: Record<string, unknown> = {}) {
    const pub = JSON.parse((await f.remote.read('meta.json'))!.text).users[victim].pub;
    const key = await exportKey(await generateKey());
    const path = `grants/${victim}/${spaceId}.enc`;
    await f.remote.write(path, JSON.stringify(await sealTo(pub, { spaceId, key, ...extra }, path)));
    return { path, key };
  }

  it('a grant planted by a token holder (no or wrong mac) is ignored and left in place', async () => {
    const f = await family();
    // fake space, no mac
    const a = await forge(f, f.inv.userId, 'FAKESPACE1');
    // fake space, mac made with a key the member does not hold
    const b = await forge(f, f.inv.userId, 'FAKESPACE2', { mac: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
    const m = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(m.keyring.key('FAKESPACE1')).toBeUndefined();
    expect(m.keyring.key('FAKESPACE2')).toBeUndefined();
    expect(await f.remote.read(a.path)).not.toBeNull();
    expect(await f.remote.read(b.path)).not.toBeNull();
    // a key adopted for a space the admin created but has not granted yet is refused too
    const r = await createSpace(f.admin, SPACE('Space 10', []));
    const c = await forge(f, f.inv.userId, r.spaceId);
    const m2 = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(m2.keyring.key(r.spaceId)).toBeUndefined();
    expect(await f.remote.read(c.path)).not.toBeNull();
  });

  it('a real grant from the admin carries a mac that verifies', async () => {
    const f = await family();
    expect(typeof f.member.keyFile.grantMac).toBe('string');
    const r = await createSpace(f.admin, SPACE('Space 11', [f.inv.userId]));
    const m = await unlock(f.memberCode, MEMBER_PW, factory(f.remote));
    expect(m.keyring.key(r.spaceId)).toBeTruthy();
    expect(await f.remote.read(`grants/${f.inv.userId}/${r.spaceId}.enc`)).toBeNull();
  });

  it('after a reset invite the key file holds the new mac key and new grants verify', async () => {
    const f = await family();
    const old = f.member.keyFile.grantMac;
    const reset = await createInvite(f.admin, { userId: f.inv.userId, displayName: 'User B' });
    const acc = await acceptInvite(reset.code, reset.secret, 'member password 3', factory(f.remote));
    expect(typeof acc.session.keyFile.grantMac).toBe('string');
    expect(acc.session.keyFile.grantMac).not.toBe(old);
    const r = await createSpace(f.admin, SPACE('Space 12', [f.inv.userId]));
    const m = await unlock(acc.loginCode, 'member password 3', factory(f.remote));
    expect(m.keyring.key(r.spaceId)).toBeTruthy();
    expect(m.keyFile.grantMac).toBe(acc.session.keyFile.grantMac);
  });
});

describe('createSpace categories', () => {
  it('records the given categories in the new space together with its meta', async () => {
    const { session } = await setup();
    const r = await createSpace(session, {
      ...SPACE('Space 13', []),
      categories: [{ name: 'Cat 1', icon: 'a', color: '#111111' }, { name: 'Cat 2', icon: 'b', color: '#222222' }],
    });
    const { state } = await stateOf(session, r.spaceId);
    expect(state.meta?.name).toBe('Space 13');
    expect(Object.values(state.category).map((c) => c.name).sort()).toEqual(['Cat 1', 'Cat 2']);
  });
});

describe('device id', () => {
  const eventDirs = async (remote: RemoteStore, spaceId: string) =>
    [...new Set((await remote.list()).map((f) => f.path).filter((p) => p.startsWith(`spaces/${spaceId}/events/`)).map((p) => p.split('/')[3]))];

  it('two unlocks with the same device id write vault events into one file path', async () => {
    const { remote, session, loginCode } = await setup();
    const adminSpace = session.keyFile.adminSpaceId!;
    const before = await eventDirs(remote, adminSpace);
    const a = await unlock(loginCode, ADMIN_PW, factory(remote), { deviceId: 'DEVICE1' });
    expect(a.deviceId).toBe('DEVICE1');
    await createInvite(a, { displayName: 'User B' }); // records in the admin space
    const b = await unlock(loginCode, ADMIN_PW, factory(remote), { deviceId: 'DEVICE1' });
    await createInvite(b, { displayName: 'User C' });
    const added = (await eventDirs(remote, adminSpace)).filter((d) => !before.includes(d));
    expect(added).toEqual(['DEVICE1']);
    const files = (await remote.list()).filter((f) => f.path.startsWith(`spaces/${adminSpace}/events/DEVICE1/`));
    expect(files).toHaveLength(1);
  });

  it('createVault, acceptInvite and recovery accept a device id; an invalid or missing one is random', async () => {
    const remote = new MemoryRemote();
    const v = await createVault({
      remote, owner: OWNER, repo: REPO, token: TOKEN, adminName: 'User A', password: ADMIN_PW,
      firstSpace: { name: 'Space 1', currency: 'USD', periodStartDay: 26 }, deviceId: 'DEVICE2',
    });
    expect(v.session.deviceId).toBe('DEVICE2');
    expect((await eventDirs(remote, v.session.keyFile.adminSpaceId!))).toEqual(['DEVICE2']);
    const inv = await createInvite(v.session, { displayName: 'User B' });
    const acc = await acceptInvite(inv.code, inv.secret, MEMBER_PW, factory(remote), { deviceId: 'DEVICE3' });
    expect(acc.session.deviceId).toBe('DEVICE3');
    const r = await unlockWithRecovery({ phrase: v.recoveryPhrase, owner: OWNER, repo: REPO, token: TOKEN, deviceId: 'DEVICE2' }, factory(remote));
    expect(r.deviceId).toBe('DEVICE2');
    const x = await unlock(v.loginCode, ADMIN_PW, factory(remote), { deviceId: '../bad' });
    expect(x.deviceId).not.toBe('../bad');
    const y = await unlock(v.loginCode, ADMIN_PW, factory(remote));
    expect(y.deviceId).not.toBe(x.deviceId);
  });
});

describe('expired token at unlock', () => {
  /** a remote that rejects every call made with a token other than `valid` */
  function gated(remote: RemoteStore, valid: { t: string }): RemoteFactory {
    return (o, r, t) => {
      const check = () => {
        if (t !== valid.t) throw new RemoteError('auth', 'bad credentials', 401);
      };
      return new Proxy(remote, {
        get(target, prop, recv) {
          const v = Reflect.get(target, prop, recv);
          if (typeof v !== 'function') return v;
          return async (...a: unknown[]) => {
            check();
            return (v as (...x: unknown[]) => unknown).apply(target, a);
          };
        },
      });
    };
  }

  it('admin: a new token reopens the vault, rewrites the key file and returns a new login code', async () => {
    const { remote, session, loginCode } = await setup();
    const valid = { t: 'token-new' }; // the old token expired
    await expect(unlock(loginCode, ADMIN_PW, gated(remote, valid))).rejects.toMatchObject({ code: 'auth' });
    const r = await unlockWithNewToken(loginCode, ADMIN_PW, 'token-new', gated(remote, valid), { deviceId: 'DEVICE9' });
    expect(r.session.userId).toBe(session.userId);
    expect(r.session.keyFile.token).toBe('token-new');
    expect(r.session.deviceId).toBe('DEVICE9');
    expect(decodeLoginCode(r.loginCode).u).toBe(session.userId);
    // the new code unlocks normally and carries the new token
    const seen: string[] = [];
    const again = await unlock(r.loginCode, ADMIN_PW, (o, rr, t) => {
      seen.push(t);
      return gated(remote, valid)(o, rr, t);
    });
    expect(seen).toEqual(['token-new']);
    expect(again.keyFile.token).toBe('token-new');
  });

  it('wrong password → DecryptError before the new token is used', async () => {
    const { remote, loginCode } = await setup();
    const used: string[] = [];
    await expect(
      unlockWithNewToken(loginCode, 'wrong password', 'token-new', (o, r, t) => {
        used.push(t);
        return remote;
      }),
    ).rejects.toBeInstanceOf(DecryptError);
    expect(used).toEqual([]);
  });

  it('a public repository is refused before anything is written', async () => {
    const { remote, loginCode } = await setup();
    const before = await dump(remote);
    const pub = new Proxy(remote, {
      get(target, prop, recv) {
        if (prop === 'info') return async () => ({ isPrivate: false });
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    await expect(unlockWithNewToken(loginCode, ADMIN_PW, 'token-new', () => pub)).rejects.toMatchObject({ code: 'public-repo' });
    expect(await dump(remote)).toEqual(before);
  });

  it('a member cannot replace the token: needs a new invite', async () => {
    const f = await family();
    const before = (await f.remote.read(`keys/${f.inv.userId}.enc`))!.text;
    await expect(unlockWithNewToken(f.memberCode, MEMBER_PW, 'token-new', factory(f.remote))).rejects.toThrow('member-needs-invite');
    expect((await f.remote.read(`keys/${f.inv.userId}.enc`))!.text).toBe(before);
  });
});

describe('grant sync at unlock', () => {
  it('the admin unlock returns the grant result it computed', async () => {
    const { remote, session, loginCode } = await setup();
    const inv = await createInvite(session, { displayName: 'User B' });
    await createSpace(session, SPACE('Space 30', [inv.userId]));
    const a = await unlock(loginCode, ADMIN_PW, factory(remote));
    expect(a.grants).toEqual({ granted: [], pending: [inv.userId], mismatched: [] });
    const acc = await acceptInvite(inv.code, inv.secret, MEMBER_PW, factory(remote));
    expect(acc.session.grants).toBeUndefined();
  });
});
