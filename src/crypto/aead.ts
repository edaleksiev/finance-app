import { fromB64url, toB64url } from '../core/b64';

/** AES-256-GCM envelope. `iv` (12 bytes) and `ct` (ciphertext + 16-byte tag) are base64url. */
export interface Envelope {
  v: 1;
  iv: string;
  ct: string;
}

/** Thrown for any failure to open an envelope: wrong key, wrong AAD, tampering, malformed input. */
export class DecryptError extends Error {
  constructor(message = 'decryption failed') {
    super(message);
    this.name = 'DecryptError';
  }
}

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const enc = new TextEncoder();
const IV_BYTES = 12;
const KEY_BYTES = 32;

export function aesKeyParams(): AesKeyGenParams {
  return { name: 'AES-GCM', length: 256 };
}

/** New random AES-GCM 256 key (extractable, so it can be wrapped/shared). */
export function generateKey(): Promise<CryptoKey> {
  return subtle().generateKey(aesKeyParams(), true, ['encrypt', 'decrypt']) as Promise<CryptoKey>;
}

/** Raw key bytes as base64url. */
export async function exportKey(k: CryptoKey): Promise<string> {
  return toB64url(new Uint8Array(await subtle().exportKey('raw', k)));
}

/** Import a base64url raw 256-bit AES-GCM key (extractable, like generateKey). */
export async function importKey(s: string): Promise<CryptoKey> {
  const raw = fromB64url(s);
  if (raw.length !== KEY_BYTES) throw new Error('invalid key');
  return importRawAesKey(raw, true);
}

export function importRawAesKey(raw: Uint8Array, extractable: boolean): Promise<CryptoKey> {
  return subtle().importKey('raw', raw as BufferSource, 'AES-GCM', extractable, ['encrypt', 'decrypt']);
}

/** Encrypt JSON(value) under key with a fresh random IV; aad binds the envelope to its context/path. */
export async function seal(key: CryptoKey, value: unknown, aad: string): Promise<Envelope> {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('value is not JSON-serializable');
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
    key,
    enc.encode(json),
  );
  return { v: 1, iv: toB64url(iv), ct: toB64url(new Uint8Array(ct)) };
}

/** Decrypt and parse an envelope. Any failure → DecryptError. */
export async function open<T>(key: CryptoKey, env: Envelope, aad: string): Promise<T> {
  let pt: ArrayBuffer;
  try {
    if (typeof env !== 'object' || env === null || Array.isArray(env)) throw 0;
    const e = env as unknown as Record<string, unknown>;
    if (e.v !== 1 || typeof e.iv !== 'string' || typeof e.ct !== 'string') throw 0;
    const iv = fromB64url(e.iv);
    const ct = fromB64url(e.ct);
    if (iv.length !== IV_BYTES) throw 0;
    pt = await subtle().decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(aad) },
      key,
      ct as BufferSource,
    );
  } catch {
    throw new DecryptError();
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pt)) as T;
  } catch {
    throw new DecryptError('decrypted data is not valid JSON');
  }
}
