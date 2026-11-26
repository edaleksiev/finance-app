import { describe, expect, it } from 'vitest';
import { DecryptError, exportKey, generateKey, importKey, open, seal, type Envelope } from '../../src/crypto/aead';
import { fromB64url, toB64url } from '../../src/core/b64';

const AAD = 'spaces/s1/entries/e1.json';

describe('aead', () => {
  it('seal/open round-trips structured values', async () => {
    const k = await generateKey();
    const value = { a: 1, b: 'text', c: [true, null], d: { e: 2500 } };
    const env = await seal(k, value, AAD);
    expect(env.v).toBe(1);
    expect(typeof env.iv).toBe('string');
    expect(typeof env.ct).toBe('string');
    expect(fromB64url(env.iv).length).toBe(12);
    expect(JSON.stringify(env)).not.toContain('text');
    expect(await open(k, env, AAD)).toEqual(value);
  });

  it('open with another key throws DecryptError', async () => {
    const env = await seal(await generateKey(), { x: 1 }, AAD);
    await expect(open(await generateKey(), env, AAD)).rejects.toBeInstanceOf(DecryptError);
  });

  it('open with a different AAD throws DecryptError (swapped file)', async () => {
    const k = await generateKey();
    const env = await seal(k, { x: 1 }, AAD);
    await expect(open(k, env, 'spaces/s1/entries/e2.json')).rejects.toBeInstanceOf(DecryptError);
  });

  it('flipped ciphertext byte throws DecryptError', async () => {
    const k = await generateKey();
    const env = await seal(k, { x: 1 }, AAD);
    const ct = fromB64url(env.ct);
    ct[0] ^= 1;
    await expect(open(k, { ...env, ct: toB64url(ct) }, AAD)).rejects.toBeInstanceOf(DecryptError);
  });

  it('tampered iv throws DecryptError', async () => {
    const k = await generateKey();
    const env = await seal(k, { x: 1 }, AAD);
    const iv = fromB64url(env.iv);
    iv[0] ^= 1;
    await expect(open(k, { ...env, iv: toB64url(iv) }, AAD)).rejects.toBeInstanceOf(DecryptError);
  });

  it('two seals of the same value use different ivs', async () => {
    const k = await generateKey();
    const a = await seal(k, { x: 1 }, AAD);
    const b = await seal(k, { x: 1 }, AAD);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it('malformed envelopes throw DecryptError', async () => {
    const k = await generateKey();
    const env = await seal(k, { x: 1 }, AAD);
    const bad: unknown[] = [
      null,
      undefined,
      'string',
      42,
      [],
      { ...env, v: 2 },
      { iv: env.iv, ct: env.ct },
      { ...env, iv: '%%%not b64%%%' },
      { ...env, ct: '%%%not b64%%%' },
      { ...env, iv: 123 },
      { ...env, ct: '' },
    ];
    for (const b of bad) {
      await expect(open(k, b as Envelope, AAD)).rejects.toBeInstanceOf(DecryptError);
    }
  });

  it('non-JSON plaintext after successful decryption throws DecryptError', async () => {
    const k = await generateKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(AAD) },
        k,
        new TextEncoder().encode('{not json'),
      ),
    );
    const env: Envelope = { v: 1, iv: toB64url(iv), ct: toB64url(ct) };
    await expect(open(k, env, AAD)).rejects.toBeInstanceOf(DecryptError);
  });

  it('DecryptError is an Error', () => {
    const e = new DecryptError('x');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('DecryptError');
  });

  it('exportKey/importKey round-trip', async () => {
    const k = await generateKey();
    expect(k.extractable).toBe(true);
    const s = await exportKey(k);
    expect(fromB64url(s).length).toBe(32);
    const k2 = await importKey(s);
    const env = await seal(k, { x: 1 }, AAD);
    expect(await open(k2, env, AAD)).toEqual({ x: 1 });
    expect(await exportKey(k2)).toBe(s);
  });

  it('importKey rejects wrong-length keys', async () => {
    await expect(importKey(toB64url(new Uint8Array(16)))).rejects.toThrow();
  });
});
