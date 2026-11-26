import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { fromB64url, toB64url } from '../core/b64';
import { newId } from '../core/ids';
import type { Currency } from '../core/money';
import { DecryptError, exportKey, generateKey, importKey, importRawAesKey, open, seal, type Envelope } from '../crypto/aead';
import { generateKeyPair, openFrom, sealTo } from '../crypto/ecdh';
import { deriveKey, newSalt, PBKDF2_ITERATIONS } from '../crypto/kdf';
import { newRecovery, normalizePhrase, recoveryKey } from '../crypto/recovery';
import type { Category, ID, InviteRec, SpaceMeta, SpaceState, UserRec } from '../domain/types';
import { MemoryCache } from '../storage/cache';
import { RemoteError, type RemoteStore } from '../storage/remote';
import { SyncEngine, type Keyring, type SyncStatus } from '../sync/engine';
import {
  decodeInvite,
  decodeLoginCode,
  encodeInvite,
  encodeLoginCode,
  newSecret,
  normalizeSecret,
  SAFE_ID,
} from './codes';

// ---------- types ----------

export interface KeyFile {
  userId: ID;
  role: 'admin' | 'member';
  displayName: string;
  token: string;
  owner: string;
  repo: string;
  priv: JsonWebKey;
  /** spaceId → b64url raw AES key */
  spaces: Record<ID, string>;
  adminSpaceId?: ID;
  /**
   * Admin only: b64url raw recovery key. Kept inside the (sealed) key file so that every later change
   * (e.g. a new space) can also be written to `keys/<adminId>.recovery.enc`.
   */
  recovery?: string;
  /**
   * Member only: b64url mac key of the accepted invite. Grants must carry
   * HMAC-SHA256(grantMac, 'grant|' + userId + '|' + spaceId + '|' + key); others are ignored, because every
   * token holder can write a grant sealed to this user's public key.
   */
  grantMac?: string;
}

export interface Session {
  userId: ID;
  role: 'admin' | 'member';
  displayName: string;
  remote: RemoteStore;
  keyring: SpaceKeyring;
  keyFile: KeyFile;
  /** Stable for the lifetime of this session; used for event files written by the vault. */
  deviceId: ID;
  /** Non-extractable, memory only. null after a recovery unlock until changePassword() is called. */
  passwordKey: CryptoKey | null;
  /** KDF parameters of passwordKey (needed to issue login codes). null together with passwordKey. */
  kdf: { salt: string; iter: number } | null;
  /** Admin: result of the grant sync run by unlock (the app shows it without running it again). */
  grants?: GrantResult;
}

export type RemoteFactory = (owner: string, repo: string, token: string) => RemoteStore;

export interface InvitePayload {
  token: string;
  userId: ID;
  displayName: string;
  role: 'admin' | 'member';
  spaces: Record<ID, string>;
  expiresAt: string;
  /** b64url 32 bytes; also stored in the (encrypted) InviteRec */
  macKey: string;
}

export interface GrantResult {
  /** users that received at least one grant */
  granted: ID[];
  /** users without a verified public key yet (not accepted, or mac does not verify) */
  pending: ID[];
  /** users whose meta.json public key differs from the pinned one (Error('pubkey-mismatch') per user): refused */
  mismatched: ID[];
}

interface MetaUser {
  salt: string;
  iter: number;
  pub: JsonWebKey;
  /** b64url HMAC-SHA256(invite macKey, userId + '|' + canonicalPub(pub)); absent for the admin */
  mac?: string;
}
interface VaultMeta {
  schema: 1;
  users: Record<ID, unknown>;
}

export class SpaceKeyring implements Keyring {
  private m = new Map<ID, CryptoKey>();
  key(spaceId: ID): CryptoKey | undefined {
    return this.m.get(spaceId);
  }
  spaceIds(): ID[] {
    return [...this.m.keys()];
  }
  set(spaceId: ID, k: CryptoKey): void {
    this.m.set(spaceId, k);
  }
  delete(spaceId: ID): void {
    this.m.delete(spaceId);
  }
}

// ---------- configuration ----------

let kdfIterations = PBKDF2_ITERATIONS;

/** Lower the PBKDF2 cost for tests. Call with no argument to restore the default. */
export function setKdfIterationsForTests(n: number = PBKDF2_ITERATIONS): void {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('invalid iterations');
  kdfIterations = n;
}

const META = 'meta.json';
const META_RETRIES = 3;
const WRITE_RETRIES = 3;
const DEFAULT_TTL_HOURS = 24;
const ADMIN_SPACE_NAME = 'Admin';

const keyPath = (u: ID) => `keys/${u}.enc`;
const recoveryPath = (u: ID) => `keys/${u}.recovery.enc`;
const grantPath = (u: ID, s: ID) => `grants/${u}/${s}.enc`;
const invitePath = (id: ID) => `invites/${id}.json`;

// ---------- small helpers ----------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isConflict = (e: unknown) => e instanceof RemoteError && e.code === 'conflict';
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function assertAdmin(s: Session): void {
  if (s.role !== 'admin' || !s.keyFile.adminSpaceId) throw new Error('admin-only');
}

function nonEmpty(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new Error('invalid-' + what);
  return v.trim();
}

function parseEnvelopeText(text: string): Envelope {
  try {
    return JSON.parse(text) as Envelope;
  } catch {
    throw new DecryptError('not json');
  }
}

async function validSpaces(v: unknown): Promise<Record<ID, string>> {
  if (!isObj(v)) throw new DecryptError('bad spaces');
  const out: Record<ID, string> = {};
  for (const [id, k] of Object.entries(v)) {
    if (!SAFE_ID.test(id) || typeof k !== 'string') throw new DecryptError('bad spaces');
    try {
      await importKey(k);
    } catch {
      throw new DecryptError('bad space key');
    }
    out[id] = k;
  }
  return out;
}

/** Shape check of a decrypted key file; anything off → DecryptError. */
async function validKeyFile(v: unknown, userId: ID): Promise<KeyFile> {
  if (!isObj(v)) throw new DecryptError('bad key file');
  const ok =
    v.userId === userId &&
    (v.role === 'admin' || v.role === 'member') &&
    typeof v.displayName === 'string' &&
    typeof v.token === 'string' &&
    typeof v.owner === 'string' &&
    typeof v.repo === 'string' &&
    isObj(v.priv) &&
    (v.adminSpaceId === undefined || typeof v.adminSpaceId === 'string') &&
    (v.recovery === undefined || typeof v.recovery === 'string') &&
    (v.grantMac === undefined || typeof v.grantMac === 'string');
  if (!ok) throw new DecryptError('bad key file');
  const spaces = await validSpaces(v.spaces);
  if (v.role === 'admin' && (typeof v.adminSpaceId !== 'string' || !has(spaces, v.adminSpaceId))) {
    throw new DecryptError('bad key file');
  }
  const kf: KeyFile = {
    userId,
    role: v.role as KeyFile['role'],
    displayName: v.displayName as string,
    token: v.token as string,
    owner: v.owner as string,
    repo: v.repo as string,
    priv: v.priv as JsonWebKey,
    spaces,
  };
  if (v.adminSpaceId !== undefined) kf.adminSpaceId = v.adminSpaceId as string;
  if (v.recovery !== undefined) kf.recovery = v.recovery as string;
  if (v.grantMac !== undefined) kf.grantMac = v.grantMac as string;
  return kf;
}

/**
 * The device id event files are written under. A trusted device passes its stored id so that every session
 * keeps appending to the same files; anything else (no-trace mode, or an id that is not a safe path segment)
 * gets a random one per session.
 */
function sessionDeviceId(deviceId: unknown): ID {
  return typeof deviceId === 'string' && SAFE_ID.test(deviceId) ? deviceId : newId();
}

async function makeSession(
  remote: RemoteStore,
  keyFile: KeyFile,
  passwordKey: CryptoKey | null,
  kdf: Session['kdf'],
  deviceId?: ID,
): Promise<Session> {
  const keyring = new SpaceKeyring();
  for (const [id, k] of Object.entries(keyFile.spaces)) keyring.set(id, await importKey(k));
  return {
    userId: keyFile.userId,
    role: keyFile.role,
    displayName: keyFile.displayName,
    remote,
    keyring,
    keyFile,
    deviceId: sessionDeviceId(deviceId),
    passwordKey,
    kdf,
  };
}

async function makeLoginCode(s: Session): Promise<string> {
  if (!s.passwordKey || !s.kdf) throw new Error('password-required');
  const t = await seal(s.passwordKey, s.keyFile.token, 'login');
  return encodeLoginCode({ o: s.keyFile.owner, r: s.keyFile.repo, u: s.userId, s: s.kdf.salt, i: s.kdf.iter, t });
}

// ---------- meta.json ----------

function parseMeta(text: string): VaultMeta {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new DecryptError('meta.json damaged');
  }
  if (!isObj(v) || v.schema !== 1 || !isObj(v.users)) throw new DecryptError('meta.json damaged');
  return { ...v, schema: 1, users: v.users };
}

function metaUser(m: VaultMeta, userId: ID): MetaUser | null {
  if (!has(m.users, userId)) return null;
  const u = m.users[userId];
  if (!isObj(u) || typeof u.salt !== 'string' || typeof u.iter !== 'number' || !isObj(u.pub)) {
    throw new DecryptError('meta.json damaged');
  }
  return u as unknown as MetaUser;
}

async function readMeta(remote: RemoteStore): Promise<VaultMeta> {
  const r = await remote.read(META);
  if (!r) throw new Error('no-vault');
  return parseMeta(r.text);
}

/** Read-modify-write of meta.json with sha; retried on conflict. */
async function updateMeta(remote: RemoteStore, fn: (m: VaultMeta) => void): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const cur = await remote.read(META);
    if (!cur) throw new Error('no-vault');
    const m = parseMeta(cur.text);
    fn(m);
    try {
      await remote.write(META, JSON.stringify(m), cur.sha);
      return;
    } catch (e) {
      if (!isConflict(e) || attempt >= META_RETRIES) throw e;
    }
  }
}

// ---------- key files ----------

async function tryOpenKeyFile(s: Session, key: CryptoKey | null, path: string, text: string): Promise<KeyFile | null> {
  if (!key) return null;
  try {
    return await validKeyFile(await open(key, parseEnvelopeText(text), path), s.userId);
  } catch {
    return null;
  }
}

async function mergeSpaces(s: Session, other: KeyFile): Promise<void> {
  for (const [id, k] of Object.entries(other.spaces)) {
    if (has(s.keyFile.spaces, id)) continue;
    s.keyFile.spaces[id] = k;
    s.keyring.set(id, await importKey(k));
  }
}

/**
 * Write the session's key file (password copy, and the recovery copy for the admin).
 * The current remote password copy must open with `checkKey` (default: the session's password key);
 * otherwise the password was changed or reset elsewhere and Error('stale-session') is thrown without
 * writing. Only `overwrite` (accepting an invite, or a recovery session setting a password) may replace
 * a file that does not open. Space keys of the remote version are merged in before writing.
 */
async function persistKeyFile(
  s: Session,
  o: { writeKey?: CryptoKey | null; checkKey?: CryptoKey | null; overwrite?: boolean } = {},
): Promise<void> {
  const writeKey = o.writeKey === undefined ? s.passwordKey : o.writeKey;
  const checkKey = o.checkKey === undefined ? s.passwordKey : o.checkKey;
  const targets: { path: string; write: CryptoKey; check: CryptoKey | null; overwrite: boolean }[] = [];
  if (writeKey) targets.push({ path: keyPath(s.userId), write: writeKey, check: checkKey, overwrite: !!o.overwrite });
  if (s.keyFile.recovery) {
    const rk = await importRawAesKey(fromB64url(s.keyFile.recovery), false);
    // the recovery key never changes: a copy that does not open is damaged and is rewritten
    targets.push({ path: recoveryPath(s.userId), write: rk, check: rk, overwrite: true });
  }
  for (const t of targets) {
    for (let attempt = 0; ; attempt++) {
      const cur = await s.remote.read(t.path);
      if (cur) {
        const other = await tryOpenKeyFile(s, t.check, t.path, cur.text);
        if (other) await mergeSpaces(s, other);
        else if (!t.overwrite) throw new Error('stale-session');
      }
      const text = JSON.stringify(await seal(t.write, s.keyFile, t.path));
      try {
        await s.remote.write(t.path, text, cur?.sha);
        break;
      } catch (e) {
        if (!isConflict(e) || attempt >= WRITE_RETRIES) throw e;
      }
    }
  }
}

/** Open grants addressed to this user, add them to the key file, then delete them. Never fails unlock. */
async function mergeGrants(s: Session): Promise<void> {
  const prefix = `grants/${s.userId}/`;
  let listed;
  try {
    listed = (await s.remote.list()).filter((f) => f.path.startsWith(prefix) && f.path.endsWith('.enc'));
  } catch {
    return;
  }
  const done: { path: string; sha: string }[] = [];
  let changed = false;
  for (const f of listed) {
    const spaceId = f.path.slice(prefix.length, -'.enc'.length);
    if (!SAFE_ID.test(spaceId)) continue;
    try {
      const r = await s.remote.read(f.path);
      if (!r) continue;
      const g = await openFrom<unknown>(s.keyFile.priv, JSON.parse(r.text), f.path);
      if (!isObj(g) || g.spaceId !== spaceId || typeof g.key !== 'string' || typeof g.mac !== 'string') continue;
      // only grants signed with the mac key of this user's accepted invite (i.e. by the admin) are adopted
      if (!s.keyFile.grantMac || !(await verifyGrantMac(s.keyFile.grantMac, s.userId, spaceId, g.key, g.mac))) continue;
      const k = await importKey(g.key);
      if (!has(s.keyFile.spaces, spaceId)) {
        s.keyFile.spaces[spaceId] = g.key;
        s.keyring.set(spaceId, k);
        changed = true;
      }
      done.push({ path: f.path, sha: r.sha });
    } catch {
      /* damaged or sealed to an older key pair: left in place */
    }
  }
  if (changed) {
    try {
      await persistKeyFile(s);
    } catch {
      return; // keys are usable this session; grants stay until they are persisted
    }
  }
  for (const d of done) {
    try {
      await s.remote.remove(d.path, d.sha);
    } catch {
      /* already removed / changed: merged again next time, which is idempotent */
    }
  }
}

/**
 * Member, while unlocked: adopt grants written since the unlock (e.g. a space the admin just created).
 * Returns the ids of the spaces added to the session's keyring. Never throws for damaged grants.
 */
export async function mergeNewGrants(s: Session): Promise<ID[]> {
  const before = new Set(Object.keys(s.keyFile.spaces));
  await mergeGrants(s);
  return Object.keys(s.keyFile.spaces).filter((id) => !before.has(id));
}

// ---------- short-lived sync engine for meta/admin records ----------

function pullOk(st: SyncStatus): void {
  if (st.state === 'idle') return;
  if (st.state === 'error' && st.error === 'other' && st.damaged > 0) return; // unrelated damaged files
  throw new RemoteError(st.error ?? 'other');
}

async function openEngine(s: Session, spaceIds: ID[]): Promise<{ eng: SyncEngine; ring: SpaceKeyring }> {
  const ring = new SpaceKeyring();
  for (const id of spaceIds) {
    const k = s.keyring.key(id);
    if (!k) throw new Error('unknown-space');
    ring.set(id, k);
  }
  const eng = new SyncEngine({
    remote: s.remote,
    cache: new MemoryCache(),
    keyring: ring,
    deviceId: s.deviceId,
    userId: s.userId,
    mode: 'ephemeral',
  });
  pullOk(await eng.syncOnce());
  return { eng, ring };
}

async function finishEngine(eng: SyncEngine): Promise<void> {
  const st = await eng.syncOnce();
  if (st.pending > 0) throw new RemoteError(st.error ?? 'other');
}

// ---------- public-key verification and grants ----------

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const utf8 = (t: string) => new TextEncoder().encode(t);

/** Canonical JSON of the public members of an EC JWK, in fixed order; null if not an EC public key. */
function canonicalPub(pub: unknown): string | null {
  if (!isObj(pub)) return null;
  const { crv, kty, x, y } = pub;
  if (typeof crv !== 'string' || typeof kty !== 'string' || typeof x !== 'string' || typeof y !== 'string') return null;
  return JSON.stringify({ crv, kty, x, y });
}

async function pubHash(canon: string): Promise<string> {
  return toB64url(new Uint8Array(await subtle().digest('SHA-256', utf8(canon))));
}

function hmacKey(macKey: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return subtle().importKey('raw', fromB64url(macKey) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

async function pubMac(macKey: string, userId: ID, canon: string): Promise<string> {
  const k = await hmacKey(macKey, 'sign');
  return toB64url(new Uint8Array(await subtle().sign('HMAC', k, utf8(userId + '|' + canon))));
}

async function verifyPubMac(macKey: string, userId: ID, canon: string, mac: string): Promise<boolean> {
  try {
    const k = await hmacKey(macKey, 'verify');
    return await subtle().verify('HMAC', k, fromB64url(mac) as BufferSource, utf8(userId + '|' + canon));
  } catch {
    return false;
  }
}

const grantMsg = (userId: ID, spaceId: ID, key: string) => 'grant|' + userId + '|' + spaceId + '|' + key;

async function grantMacOf(macKey: string, userId: ID, spaceId: ID, key: string): Promise<string> {
  const k = await hmacKey(macKey, 'sign');
  return toB64url(new Uint8Array(await subtle().sign('HMAC', k, utf8(grantMsg(userId, spaceId, key)))));
}

async function verifyGrantMac(macKey: string, userId: ID, spaceId: ID, key: string, mac: string): Promise<boolean> {
  try {
    const k = await hmacKey(macKey, 'verify');
    return await subtle().verify('HMAC', k, fromB64url(mac) as BufferSource, utf8(grantMsg(userId, spaceId, key)));
  } catch {
    return false;
  }
}

function latestInvite(st: SpaceState, userId: ID): InviteRec | undefined {
  let best: InviteRec | undefined;
  for (const inv of Object.values(st.invite)) {
    if (inv.userId !== userId || typeof inv.createdAt !== 'string') continue;
    if (!best || inv.createdAt > best.createdAt || (inv.createdAt === best.createdAt && inv.id > best.id)) best = inv;
  }
  return best;
}

type PubCheck = { ok: true; pub: JsonWebKey; newPin?: string } | { ok: false; reason: 'pending' | 'mismatch' };

/**
 * The public key the admin may seal grants to. meta.json is writable by every token holder, so a key is
 * only trusted if it matches the pin in the (encrypted) UserRec, or, when not pinned yet, if its mac
 * verifies with the mac key of the user's latest invite (then it gets pinned).
 */
async function verifiedPub(st: SpaceState, meta: VaultMeta, userId: ID): Promise<PubCheck> {
  let mu: MetaUser | null;
  try {
    mu = metaUser(meta, userId);
  } catch {
    mu = null;
  }
  const canon = mu && canonicalPub(mu.pub);
  const rec = st.user[userId];
  const pin = rec && typeof rec.pubPin === 'string' && rec.pubPin !== '' ? rec.pubPin : null;
  if (!mu || !canon) return { ok: false, reason: 'pending' };
  const hash = await pubHash(canon);
  if (pin) return hash === pin ? { ok: true, pub: JSON.parse(canon) } : { ok: false, reason: 'mismatch' };
  const inv = latestInvite(st, userId);
  if (!inv || typeof inv.macKey !== 'string' || typeof mu.mac !== 'string') return { ok: false, reason: 'pending' };
  if (!(await verifyPubMac(inv.macKey, userId, canon, mu.mac))) return { ok: false, reason: 'pending' };
  return { ok: true, pub: JSON.parse(canon), newPin: hash };
}

/**
 * Write grants for every space in UserRec.spaceIds not yet in UserRec.grantedSpaceIds, for the given users,
 * to verified public keys only. Records the grant bookkeeping in the admin space and pushes it.
 */
async function grantMissing(s: Session, eng: SyncEngine, userIds: ID[]): Promise<GrantResult> {
  const adminSpaceId = s.keyFile.adminSpaceId!;
  const out: GrantResult = { granted: [], pending: [], mismatched: [] };
  const meta = await readMeta(s.remote); // fresh: right before sealing
  const st = eng.state(adminSpaceId);
  for (const u of userIds) {
    if (u === s.userId || !has(st.user, u)) continue;
    const rec = st.user[u];
    if (rec.role === 'admin') continue;
    const done = new Set(Array.isArray(rec.grantedSpaceIds) ? rec.grantedSpaceIds : []);
    const want = Array.isArray(rec.spaceIds) ? rec.spaceIds : [];
    const missing = [...new Set(want)].filter((id) => id !== adminSpaceId && has(s.keyFile.spaces, id) && !done.has(id));
    if (missing.length === 0) continue;
    const chk = await verifiedPub(st, meta, u);
    if (!chk.ok) {
      out[chk.reason === 'mismatch' ? 'mismatched' : 'pending'].push(u);
      continue;
    }
    // grants are signed with the mac key of the invite the member accepted (also the one its public key verified with)
    const macKey = latestInvite(st, u)?.macKey;
    if (typeof macKey !== 'string') {
      out.pending.push(u);
      continue;
    }
    for (const id of missing) {
      const path = grantPath(u, id);
      const key = s.keyFile.spaces[id];
      const mac = await grantMacOf(macKey, u, id, key);
      const sealed = JSON.stringify(await sealTo(chk.pub, { spaceId: id, key, mac }, path));
      const cur = await s.remote.read(path);
      await s.remote.write(path, sealed, cur?.sha);
      done.add(id);
    }
    await eng.record(adminSpaceId, {
      op: 'patch', type: 'user', key: u,
      data: { grantedSpaceIds: [...done], ...(chk.newPin ? { pubPin: chk.newPin } : {}) },
    });
    out.granted.push(u);
  }
  await finishEngine(eng);
  return out;
}

/** Admin only: write any missing grants for every user (e.g. spaces created before they accepted). */
export async function syncGrants(s: Session): Promise<GrantResult> {
  assertAdmin(s);
  const adminSpaceId = s.keyFile.adminSpaceId!;
  const { eng } = await openEngine(s, [adminSpaceId]);
  return grantMissing(s, eng, Object.keys(eng.state(adminSpaceId).user));
}

// ---------- public API ----------

export async function createVault(o: {
  remote: RemoteStore;
  owner: string;
  repo: string;
  token: string;
  adminName: string;
  password: string;
  firstSpace: { name: string; currency: Currency; periodStartDay: number };
  /** stored device id (trusted device); omitted → random */
  deviceId?: ID;
}): Promise<{ session: Session; recoveryPhrase: string; loginCode: string }> {
  const { remote } = o;
  const info = await remote.info();
  if (info.isPrivate !== true) throw new RemoteError('public-repo');
  if (await remote.read(META)) throw new Error('vault-exists');
  const adminName = nonEmpty(o.adminName, 'name');
  const spaceName = nonEmpty(o.firstSpace.name, 'name');
  if (typeof o.password !== 'string' || o.password === '') throw new Error('invalid-password');

  const userId = newId();
  const kp = await generateKeyPair();
  const salt = newSalt();
  const iter = kdfIterations;
  const passwordKey = await deriveKey(o.password, salt, iter);
  const adminSpaceId = newId();
  const personalId = newId();
  const rec = await newRecovery();
  const rkRaw = mnemonicToEntropy(rec.phrase, wordlist);
  const keyFile: KeyFile = {
    userId,
    role: 'admin',
    displayName: adminName,
    token: o.token,
    owner: o.owner,
    repo: o.repo,
    priv: kp.privateJwk,
    spaces: {
      [adminSpaceId]: await exportKey(await generateKey()),
      [personalId]: await exportKey(await generateKey()),
    },
    adminSpaceId,
    recovery: toB64url(rkRaw),
  };
  rkRaw.fill(0);
  const saltB64 = toB64url(salt);
  const session = await makeSession(remote, keyFile, passwordKey, { salt: saltB64, iter }, o.deviceId);
  // fail early on a bad login code shape (owner/repo)
  const loginCode = await makeLoginCode(session);
  decodeLoginCode(loginCode);

  const cur = o.firstSpace.currency;
  const { eng } = await openEngine(session, [adminSpaceId, personalId]);
  const me = [{ userId, displayName: adminName }];
  await eng.record(adminSpaceId, {
    op: 'put', type: 'meta', key: adminSpaceId,
    data: { name: ADMIN_SPACE_NAME, kind: 'admin', currencies: [cur], baseCurrency: cur, periodStartDay: 1, members: me },
  });
  await eng.record(personalId, {
    op: 'put', type: 'meta', key: personalId,
    data: { name: spaceName, kind: 'personal', currencies: [cur], baseCurrency: cur, periodStartDay: o.firstSpace.periodStartDay, members: me },
  });
  await eng.record(adminSpaceId, {
    op: 'put', type: 'user', key: userId,
    data: { displayName: adminName, role: 'admin', spaceIds: [adminSpaceId, personalId] },
  });
  await finishEngine(eng);
  await persistKeyFile(session);

  // meta.json last and create-only: it marks the vault as existing
  const meta = { schema: 1, users: { [userId]: { salt: saltB64, iter, pub: kp.publicJwk } satisfies MetaUser } };
  try {
    await remote.write(META, JSON.stringify(meta));
  } catch (e) {
    if (isConflict(e)) throw new Error('vault-exists');
    throw e;
  }
  return { session, recoveryPhrase: rec.phrase, loginCode };
}

export async function unlock(
  loginCode: string,
  password: string,
  make: RemoteFactory,
  opts: { deviceId?: ID } = {},
): Promise<Session> {
  const c = decodeLoginCode(loginCode);
  const { key, token } = await openLoginCode(c, password); // wrong password → DecryptError
  const s = await openVault(make(c.o, c.r, token), c, key, opts.deviceId);
  await afterUnlock(s);
  return s;
}

/** Derives the password key and opens the token envelope of a login code (wrong password → DecryptError). */
async function openLoginCode(c: ReturnType<typeof decodeLoginCode>, password: string): Promise<{ key: CryptoKey; token: string }> {
  if (c.i < kdfIterations) throw new Error('weak-kdf');
  const key = await deriveKey(password, fromB64url(c.s), c.i);
  const token = await open<unknown>(key, c.t, 'login');
  if (typeof token !== 'string') throw new DecryptError('bad login code');
  return { key, token };
}

/** Reads meta.json and the user's key file with `remote`; returns the session (no grant handling). */
async function openVault(remote: RemoteStore, c: ReturnType<typeof decodeLoginCode>, key: CryptoKey, deviceId?: ID): Promise<Session> {
  const mu = metaUser(await readMeta(remote), c.u);
  if (!mu) throw new Error('unknown-user');
  if (mu.iter < kdfIterations) throw new Error('weak-kdf');
  const path = keyPath(c.u);
  const r = await remote.read(path);
  if (!r) throw new DecryptError('key file missing');
  const keyFile = await validKeyFile(await open(key, parseEnvelopeText(r.text), path), c.u);
  return makeSession(remote, keyFile, key, { salt: c.s, iter: c.i }, deviceId);
}

/** Grants: a member adopts its signed grants; the admin writes missing ones (best effort, result kept). */
async function afterUnlock(s: Session): Promise<void> {
  await mergeGrants(s);
  if (s.role === 'admin') {
    try {
      s.grants = await syncGrants(s);
    } catch {
      /* best effort: retried at the next admin unlock */
    }
  }
}

/**
 * Admin, when the token inside the login code no longer works (expired or revoked): the password is checked
 * against the login code first, then the vault is opened with `newToken` (the repository must be private),
 * the key file is rewritten with the new token and a new login code is returned. A member cannot do this
 * (Error('member-needs-invite')): the admin issues a new invite instead.
 */
export async function unlockWithNewToken(
  loginCode: string,
  password: string,
  newToken: string,
  make: RemoteFactory,
  opts: { deviceId?: ID } = {},
): Promise<{ session: Session; loginCode: string }> {
  const c = decodeLoginCode(loginCode);
  const t = nonEmpty(newToken, 'token');
  const { key } = await openLoginCode(c, password); // wrong password → DecryptError, before the new token is used
  const remote = make(c.o, c.r, t);
  const info = await remote.info();
  if (info.isPrivate !== true) throw new RemoteError('public-repo');
  const s = await openVault(remote, c, key, opts.deviceId);
  if (s.role !== 'admin') throw new Error('member-needs-invite');
  const code = await updateToken(s, t);
  await afterUnlock(s);
  return { session: s, loginCode: code };
}

export async function unlockWithRecovery(
  o: { phrase: string; owner: string; repo: string; token: string; deviceId?: ID },
  make: RemoteFactory,
): Promise<Session> {
  const rk = await recoveryKey(o.phrase); // Error('invalid phrase')
  const remote = make(o.owner, o.repo, o.token);
  const re = /^keys\/([A-Za-z0-9_-]{1,64})\.recovery\.enc$/;
  for (const f of await remote.list()) {
    const m = re.exec(f.path);
    if (!m) continue;
    let kf: KeyFile;
    try {
      const r = await remote.read(f.path);
      if (!r) continue;
      kf = await validKeyFile(await open(rk, parseEnvelopeText(r.text), f.path), m[1]);
    } catch {
      continue;
    }
    if (kf.role !== 'admin') continue;
    kf.token = o.token;
    kf.owner = o.owner;
    kf.repo = o.repo;
    const raw = mnemonicToEntropy(normalizePhrase(o.phrase), wordlist);
    kf.recovery = toB64url(raw);
    raw.fill(0);
    // no password key until the admin sets a new password with changePassword()
    return makeSession(remote, kf, null, null, o.deviceId);
  }
  throw new DecryptError('no recovery file opens with this phrase');
}

export async function createSpace(
  s: Session,
  draft: {
    name: string;
    kind: 'personal' | 'shared';
    currencies: Currency[];
    baseCurrency: Currency;
    periodStartDay: number;
    memberIds: ID[];
    /** recorded in the new space together with its meta (same push) */
    categories?: Omit<Category, 'id'>[];
  },
): Promise<{ spaceId: ID; pendingMembers: ID[]; mismatchedMembers: ID[] }> {
  assertAdmin(s);
  const name = nonEmpty(draft.name, 'name');
  if (draft.kind !== 'personal' && draft.kind !== 'shared') throw new Error('invalid-kind');
  const memberIds = [...new Set(draft.memberIds)];
  const adminSpaceId = s.keyFile.adminSpaceId!;

  const { eng, ring } = await openEngine(s, [adminSpaceId]);
  const users = eng.state(adminSpaceId).user;
  for (const m of memberIds) if (!SAFE_ID.test(m) || !has(users, m)) throw new Error('unknown-member');

  // the admin keeps every space key: persist it before anything is encrypted with it
  const id = newId();
  const key = await generateKey();
  s.keyFile.spaces[id] = await exportKey(key);
  s.keyring.set(id, key);
  try {
    await persistKeyFile(s);
  } catch (e) {
    delete s.keyFile.spaces[id];
    s.keyring.delete(id);
    throw e;
  }
  ring.set(id, key);

  const members = memberIds.map((m) => ({ userId: m, displayName: users[m].displayName }));
  await eng.record(id, {
    op: 'put', type: 'meta', key: id,
    data: { name, kind: draft.kind, currencies: [...draft.currencies], baseCurrency: draft.baseCurrency, periodStartDay: draft.periodStartDay, members } satisfies Omit<SpaceMeta, 'id'>,
  });
  for (const c of draft.categories ?? []) {
    await eng.record(id, { op: 'put', type: 'category', key: newId(), data: { ...c } });
  }
  for (const m of memberIds) {
    const prev = Array.isArray(users[m].spaceIds) ? users[m].spaceIds : [];
    await eng.record(adminSpaceId, { op: 'patch', type: 'user', key: m, data: { spaceIds: [...prev.filter((x) => x !== id), id] } });
  }
  await finishEngine(eng);

  const r = await grantMissing(s, eng, memberIds);
  return { spaceId: id, pendingMembers: r.pending, mismatchedMembers: r.mismatched };
}

export async function createInvite(
  s: Session,
  o: { userId?: ID; displayName: string; spaceIds?: ID[]; ttlHours?: number },
): Promise<{ code: string; secret: string; userId: ID }> {
  assertAdmin(s);
  const displayName = nonEmpty(o.displayName, 'name');
  const ttl = o.ttlHours ?? DEFAULT_TTL_HOURS;
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) throw new Error('invalid-ttl');
  const adminSpaceId = s.keyFile.adminSpaceId!;

  const { eng, ring } = await openEngine(s, [adminSpaceId]);
  const adminState = eng.state(adminSpaceId);
  const users = adminState.user;
  let userId: ID;
  let spaceIds: ID[];
  const reset = o.userId !== undefined;
  if (reset) {
    userId = o.userId!;
    if (userId === s.userId) throw new Error('cannot-reset-self');
    const rec: UserRec | undefined = has(users, userId) ? users[userId] : undefined;
    if (!rec) throw new Error('unknown-member');
    if (rec.role === 'admin') throw new Error('cannot-reset-admin');
    spaceIds = o.spaceIds ?? (Array.isArray(rec.spaceIds) ? rec.spaceIds : []);
  } else {
    userId = newId();
    spaceIds = o.spaceIds ?? [];
  }
  spaceIds = [...new Set(spaceIds)];
  const spaces: Record<ID, string> = {};
  for (const id of spaceIds) {
    if (id === adminSpaceId || !has(s.keyFile.spaces, id)) throw new Error('unknown-space');
    spaces[id] = s.keyFile.spaces[id];
    ring.set(id, s.keyring.key(id)!);
  }
  pullOk(await eng.syncOnce()); // read the meta of the granted spaces
  const earlier = Object.values(adminState.invite).filter((inv) => inv.userId === userId && !inv.acceptedAt);

  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttl * 3600_000).toISOString();
  const macKey = toB64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const payload: InvitePayload = { token: s.keyFile.token, userId, displayName, role: 'member', spaces, expiresAt, macKey };
  const secret = newSecret();
  const salt = newSalt();
  const key = await deriveKey(normalizeSecret(secret)!, salt, kdfIterations);
  const t = await seal(key, payload, 'invite');
  const inviteId = newId();

  await eng.record(adminSpaceId, {
    op: 'put', type: 'invite', key: inviteId,
    data: { userId, createdAt, expiresAt, macKey } satisfies Omit<InviteRec, 'id'>,
  });
  // the payload carries every listed space key; a reset unpins the old public key
  if (reset) {
    await eng.record(adminSpaceId, { op: 'patch', type: 'user', key: userId, data: { displayName, spaceIds, grantedSpaceIds: spaceIds, pubPin: null } });
  } else {
    await eng.record(adminSpaceId, { op: 'put', type: 'user', key: userId, data: { displayName, role: 'member', spaceIds, grantedSpaceIds: spaceIds } });
  }
  for (const id of spaceIds) {
    const meta = eng.state(id).meta;
    if (!meta) continue;
    const members = Array.isArray(meta.members) ? meta.members : [];
    const i = members.findIndex((m) => m.userId === userId);
    if (i >= 0 && members[i].displayName === displayName) continue;
    const next = i >= 0 ? members.map((m, j) => (j === i ? { userId, displayName } : m)) : [...members, { userId, displayName }];
    await eng.record(id, { op: 'patch', type: 'meta', key: id, data: { members: next } });
  }
  await finishEngine(eng);

  // only the newest invite of a user stays usable
  for (const inv of earlier) {
    const path = invitePath(inv.id);
    const cur = await s.remote.read(path);
    if (!cur) continue;
    try {
      await s.remote.remove(path, cur.sha);
    } catch (e) {
      if (!(e instanceof RemoteError && e.status === 404)) throw e;
    }
  }

  // the marker makes the invite usable: written last
  await s.remote.write(invitePath(inviteId), JSON.stringify({ expiresAt }));
  const code = encodeInvite({ o: s.keyFile.owner, r: s.keyFile.repo, id: inviteId, s: toB64url(salt), t });
  return { code, secret, userId };
}

async function validPayload(v: unknown): Promise<InvitePayload> {
  if (
    !isObj(v) ||
    typeof v.token !== 'string' ||
    typeof v.userId !== 'string' ||
    !SAFE_ID.test(v.userId) ||
    typeof v.displayName !== 'string' ||
    v.role !== 'member' ||
    typeof v.expiresAt !== 'string' ||
    Number.isNaN(Date.parse(v.expiresAt)) ||
    typeof v.macKey !== 'string'
  ) {
    throw new DecryptError('bad invite');
  }
  let macLen = 0;
  try {
    macLen = fromB64url(v.macKey).length;
  } catch {
    /* checked below */
  }
  if (macLen !== 32) throw new DecryptError('bad invite');
  const spaces = await validSpaces(v.spaces);
  return { token: v.token, userId: v.userId, displayName: v.displayName, role: 'member', spaces, expiresAt: v.expiresAt, macKey: v.macKey };
}

export async function acceptInvite(
  code: string,
  secret: string,
  newPassword: string,
  make: RemoteFactory,
  opts: { deviceId?: ID } = {},
): Promise<{ session: Session; loginCode: string }> {
  const c = decodeInvite(code);
  if (typeof newPassword !== 'string' || newPassword === '') throw new Error('invalid-password');
  const norm = normalizeSecret(secret);
  if (!norm) throw new DecryptError('wrong secret');
  const ikey = await deriveKey(norm, fromB64url(c.s), kdfIterations);
  const p = await validPayload(await open<unknown>(ikey, c.t, 'invite')); // wrong secret → DecryptError
  const now = Date.now();
  if (Date.parse(p.expiresAt) <= now) throw new Error('invite-expired');

  const remote = make(c.o, c.r, p.token);
  const mPath = invitePath(c.id);
  const marker = await remote.read(mPath);
  if (!marker) throw new Error('invite-used');
  let mExp = NaN;
  try {
    const m = JSON.parse(marker.text) as unknown;
    if (isObj(m) && typeof m.expiresAt === 'string') mExp = Date.parse(m.expiresAt);
  } catch {
    /* unparsable marker: treated as expired */
  }
  if (!(mExp > now)) throw new Error('invite-expired');

  // claim the invite before writing anything: a concurrent or repeated accept loses here
  try {
    await remote.remove(mPath, marker.sha);
  } catch (e) {
    if (isConflict(e) || (e instanceof RemoteError && e.status === 404)) throw new Error('invite-used');
    throw e;
  }

  const kp = await generateKeyPair();
  const salt = newSalt();
  const iter = kdfIterations;
  const saltB64 = toB64url(salt);
  const passwordKey = await deriveKey(newPassword, salt, iter);
  const keyFile: KeyFile = {
    userId: p.userId,
    role: p.role,
    displayName: p.displayName,
    token: p.token,
    owner: c.o,
    repo: c.r,
    priv: kp.privateJwk,
    spaces: p.spaces,
    grantMac: p.macKey,
  };
  const session = await makeSession(remote, keyFile, passwordKey, { salt: saltB64, iter }, opts.deviceId);
  // key file first (a reset overwrites the old one), then the public key others seal grants to
  await persistKeyFile(session, { overwrite: true });
  const canon = canonicalPub(kp.publicJwk)!;
  const mac = await pubMac(p.macKey, p.userId, canon);
  await updateMeta(remote, (m) => {
    m.users[p.userId] = { salt: saltB64, iter, pub: kp.publicJwk, mac } satisfies MetaUser;
  });
  return { session, loginCode: await makeLoginCode(session) };
}

export async function changePassword(s: Session, newPassword: string): Promise<string> {
  if (typeof newPassword !== 'string' || newPassword === '') throw new Error('invalid-password');
  // the remote key file must still be ours (not changed or reset on another device)
  if (s.passwordKey) {
    const cur = await s.remote.read(keyPath(s.userId));
    if (cur && !(await tryOpenKeyFile(s, s.passwordKey, keyPath(s.userId), cur.text))) throw new Error('stale-session');
  }
  const salt = newSalt();
  const iter = kdfIterations;
  const saltB64 = toB64url(salt);
  const key = await deriveKey(newPassword, salt, iter);
  // meta first: if it fails nothing changed; if the key file write then fails, the old login still works
  await updateMeta(s.remote, (m) => {
    const u = metaUser(m, s.userId);
    if (!u) throw new Error('unknown-user');
    m.users[s.userId] = { ...u, salt: saltB64, iter } satisfies MetaUser;
  });
  // a recovery session has no password key: it may replace the file sealed with the lost password
  await persistKeyFile(s, { writeKey: key, checkKey: s.passwordKey, overwrite: !s.passwordKey });
  s.passwordKey = key;
  s.kdf = { salt: saltB64, iter };
  return makeLoginCode(s);
}

export async function updateToken(s: Session, token: string): Promise<string> {
  if (!s.passwordKey) throw new Error('password-required');
  const t = nonEmpty(token, 'token');
  const prev = s.keyFile.token;
  s.keyFile.token = t;
  try {
    await persistKeyFile(s);
  } catch (e) {
    s.keyFile.token = prev;
    throw e;
  }
  return makeLoginCode(s);
}
