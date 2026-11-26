import { describe, expect, it } from 'vitest';
import { deriveKey, newSalt, PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { DecryptError, open, seal } from '../../src/crypto/aead';

describe('kdf', () => {
  it('default iteration count is 600000', () => {
    expect(PBKDF2_ITERATIONS).toBe(600000);
  });

  it('newSalt is 16 random bytes', () => {
    const a = newSalt();
    const b = newSalt();
    expect(a).toBeInstanceOf(Uint8Array);
    expect(a.length).toBe(16);
    expect(Array.from(a)).not.toEqual(Array.from(b));
  });

  it('same password+salt derive interchangeable keys; other password does not', async () => {
    const salt = newSalt();
    const k1 = await deriveKey('pw', salt, 1000);
    const k2 = await deriveKey('pw', salt, 1000);
    expect(k1.extractable).toBe(false);
    expect(k1.usages.sort()).toEqual(['decrypt', 'encrypt']);
    const e1 = await seal(k1, { n: 1 }, 'ctx');
    const e2 = await seal(k2, { n: 2 }, 'ctx');
    expect(await open(k2, e1, 'ctx')).toEqual({ n: 1 });
    expect(await open(k1, e2, 'ctx')).toEqual({ n: 2 });
    const k3 = await deriveKey('pw2', salt, 1000);
    await expect(open(k3, e1, 'ctx')).rejects.toBeInstanceOf(DecryptError);
  });

  it('different salt gives a different key', async () => {
    const k1 = await deriveKey('pw', newSalt(), 1000);
    const k2 = await deriveKey('pw', newSalt(), 1000);
    const e = await seal(k1, 1, 'ctx');
    await expect(open(k2, e, 'ctx')).rejects.toBeInstanceOf(DecryptError);
  });
});
