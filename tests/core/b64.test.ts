import { describe, expect, it } from 'vitest';
import { toB64url, fromB64url } from '../../src/core/b64';

describe('b64url', () => {
  it('round-trips all lengths, url-safe, no padding', () => {
    for (let n = 0; n < 40; n++) {
      const u = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 250) & 255);
      const s = toB64url(u);
      expect(s).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(fromB64url(s)).toEqual(u);
    }
  });
  it('known value', () => expect(toB64url(Uint8Array.from([251, 255]))).toBe('-_8'));
});
