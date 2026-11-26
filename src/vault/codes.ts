import { fromB64url, toB64url } from '../core/b64';
import type { Envelope } from '../crypto/aead';
import { PBKDF2_ITERATIONS } from '../crypto/kdf';
import type { ID } from '../domain/types';

/**
 * Login code: 'L1.' + b64url(JSON). Carries the repo location and the user's KDF parameters in plaintext;
 * the token is only inside `t`, sealed with the password key (AAD 'login').
 */
export interface LoginCode {
  o: string;
  r: string;
  u: ID;
  /** b64url 16-byte salt */
  s: string;
  i: number;
  t: Envelope;
}

/**
 * Invite code: 'I1.' + b64url(JSON). `t` = InvitePayload sealed with a key derived from the separate
 * secret (AAD 'invite'). No name or token in plaintext.
 */
export interface InviteCode {
  o: string;
  r: string;
  id: ID;
  /** b64url 16-byte salt */
  s: string;
  t: Envelope;
}

const LOGIN_PREFIX = 'L1.';
const INVITE_PREFIX = 'I1.';
const SALT_BYTES = 16;

/** Repo-path-safe identifier (ids are 26-char ULIDs; be a little more lenient, never allow '/' or '.'). */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** GitHub owner/repo part; never '.', '..' or anything starting with a dot. */
const SAFE_REPO_PART = /^(?!\.)[A-Za-z0-9_.-]{1,100}$/;
/** Upper bound for login-code iterations (a hostile code must not stall the device). */
export const MAX_ITERATIONS = 10 * PBKDF2_ITERATIONS;

function invalid(): Error {
  return new Error('invalid-code');
}

function encodeJson(prefix: string, v: unknown): string {
  return prefix + toB64url(new TextEncoder().encode(JSON.stringify(v)));
}

function decodeJson(prefix: string, code: unknown): Record<string, unknown> {
  if (typeof code !== 'string') throw invalid();
  const c = code.replace(/\s+/g, '');
  if (!c.startsWith(prefix)) throw invalid();
  const body = c.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) throw invalid();
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromB64url(body)));
  } catch {
    throw invalid();
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw invalid();
  return v as Record<string, unknown>;
}

function isEnvelope(v: unknown): v is Envelope {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  return e.v === 1 && typeof e.iv === 'string' && typeof e.ct === 'string';
}

function isSalt(v: unknown): v is string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]+$/.test(v)) return false;
  try {
    return fromB64url(v).length === SALT_BYTES;
  } catch {
    return false;
  }
}

function checkRepo(o: Record<string, unknown>): void {
  if (typeof o.o !== 'string' || !SAFE_REPO_PART.test(o.o)) throw invalid();
  if (typeof o.r !== 'string' || !SAFE_REPO_PART.test(o.r)) throw invalid();
}

export function encodeLoginCode(c: LoginCode): string {
  return encodeJson(LOGIN_PREFIX, { o: c.o, r: c.r, u: c.u, s: c.s, i: c.i, t: c.t });
}

/** Throws Error('invalid-code') on anything malformed. */
export function decodeLoginCode(code: string): LoginCode {
  const v = decodeJson(LOGIN_PREFIX, code);
  checkRepo(v);
  if (typeof v.u !== 'string' || !SAFE_ID.test(v.u)) throw invalid();
  if (!isSalt(v.s)) throw invalid();
  if (typeof v.i !== 'number' || !Number.isSafeInteger(v.i) || v.i < 1 || v.i > MAX_ITERATIONS) throw invalid();
  if (!isEnvelope(v.t)) throw invalid();
  return { o: v.o as string, r: v.r as string, u: v.u, s: v.s, i: v.i, t: { v: 1, iv: v.t.iv, ct: v.t.ct } };
}

export function encodeInvite(c: InviteCode): string {
  return encodeJson(INVITE_PREFIX, { o: c.o, r: c.r, id: c.id, s: c.s, t: c.t });
}

/** Throws Error('invalid-code') on anything malformed. */
export function decodeInvite(code: string): InviteCode {
  const v = decodeJson(INVITE_PREFIX, code);
  checkRepo(v);
  if (typeof v.id !== 'string' || !SAFE_ID.test(v.id)) throw invalid();
  if (!isSalt(v.s)) throw invalid();
  if (!isEnvelope(v.t)) throw invalid();
  return { o: v.o as string, r: v.r as string, id: v.id, s: v.s, t: { v: 1, iv: v.t.iv, ct: v.t.ct } };
}

// ---------- invite secret (Crockford base32) ----------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SECRET_LEN = 10;

/** 10 random Crockford base32 chars (50 bits), formatted `XXXXX-XXXXX`. */
export function newSecret(): string {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(SECRET_LEN));
  const s = Array.from(b, (x) => CROCKFORD[x & 31]).join(''); // 256 % 32 === 0: unbiased
  b.fill(0);
  return formatSecret(s);
}

export function formatSecret(s: string): string {
  return s.slice(0, 5) + '-' + s.slice(5);
}

/**
 * Canonical 10-char form of user input: case-insensitive, hyphen/spaces optional, O→0, I/L→1.
 * Returns null if it cannot be a secret.
 */
export function normalizeSecret(input: string): string | null {
  if (typeof input !== 'string') return null;
  const s = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (s.length !== SECRET_LEN) return null;
  for (const ch of s) if (!CROCKFORD.includes(ch)) return null;
  return s;
}
