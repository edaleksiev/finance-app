import { describe, expect, it } from 'vitest';
import { generateKeyPair, openFrom, sealTo } from '../../src/crypto/ecdh';
import { DecryptError } from '../../src/crypto/aead';

const AAD = 'grants/u1/s1.json';

describe('ecdh', () => {
  it('generates a P-256 pair; public jwk has no private part', async () => {
    const { publicJwk, privateJwk } = await generateKeyPair();
    expect(publicJwk.kty).toBe('EC');
    expect(publicJwk.crv).toBe('P-256');
    expect(publicJwk.d).toBeUndefined();
    expect(typeof privateJwk.d).toBe('string');
  });

  it('sealTo/openFrom round-trip', async () => {
    const { publicJwk, privateJwk } = await generateKeyPair();
    const sealed = await sealTo(publicJwk, { spaceKey: 'abc' }, AAD);
    expect(sealed.epk.d).toBeUndefined();
    expect(sealed.epk.crv).toBe('P-256');
    expect(sealed.env.v).toBe(1);
    expect(await openFrom(privateJwk, sealed, AAD)).toEqual({ spaceKey: 'abc' });
  });

  it('uses a fresh ephemeral key per seal', async () => {
    const { publicJwk } = await generateKeyPair();
    const a = await sealTo(publicJwk, 1, AAD);
    const b = await sealTo(publicJwk, 1, AAD);
    expect(a.epk.x).not.toBe(b.epk.x);
  });

  it('wrong private key throws DecryptError', async () => {
    const { publicJwk } = await generateKeyPair();
    const other = await generateKeyPair();
    const sealed = await sealTo(publicJwk, { x: 1 }, AAD);
    await expect(openFrom(other.privateJwk, sealed, AAD)).rejects.toBeInstanceOf(DecryptError);
  });

  it('wrong AAD throws DecryptError', async () => {
    const { publicJwk, privateJwk } = await generateKeyPair();
    const sealed = await sealTo(publicJwk, { x: 1 }, AAD);
    await expect(openFrom(privateJwk, sealed, 'grants/u2/s1.json')).rejects.toBeInstanceOf(DecryptError);
  });

  it('malformed sealed input or epk throws DecryptError', async () => {
    const { publicJwk, privateJwk } = await generateKeyPair();
    const sealed = await sealTo(publicJwk, { x: 1 }, AAD);
    const other = await generateKeyPair();
    const bad: unknown[] = [
      null,
      {},
      { env: sealed.env },
      { epk: { kty: 'EC' }, env: sealed.env },
      { epk: other.publicJwk, env: sealed.env },
      { epk: sealed.epk, env: { ...sealed.env, v: 2 } },
    ];
    for (const b of bad) {
      await expect(openFrom(privateJwk, b as never, AAD)).rejects.toBeInstanceOf(DecryptError);
    }
  });
});
