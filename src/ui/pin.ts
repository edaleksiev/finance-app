import { fromB64url, toB64url } from '../core/b64';
import { DecryptError, open, seal, type Envelope } from '../crypto/aead';
import { deriveKey, newSalt } from '../crypto/kdf';
import type { LocalCache } from '../storage/cache';

/** Optional quick unlock on trusted devices: the PASSWORD sealed under PBKDF2(PIN, device salt). */
export const PIN_MIN_DIGITS = 6;
export const PIN_MAX_FAILS = 5;
const AAD = 'pin';

export class PinError extends Error {
  constructor(public left: number) {
    super('pin-wrong');
    this.name = 'PinError';
  }
}

export const validPin = (pin: string): boolean => new RegExp(`^\\d{${PIN_MIN_DIGITS},}$`).test(pin);

export async function hasPin(cache: LocalCache): Promise<boolean> {
  return (await cache.get('pin')) !== undefined;
}

export async function clearPin(cache: LocalCache): Promise<void> {
  for (const k of await cache.keys('pin')) await cache.del(k);
}

export async function enablePin(cache: LocalCache, pin: string, password: string): Promise<void> {
  if (!validPin(pin)) throw new Error('invalid-pin');
  const salt = newSalt();
  const env = await seal(await deriveKey(pin, salt), password, AAD);
  await cache.set('pin:salt', toB64url(salt));
  await cache.set('pin:fails', 0);
  await cache.set('pin', env);
}

/** Returns the password. Wrong PIN → PinError(left); after 5 in a row the pin* keys are deleted (left 0). */
export async function unlockWithPin(cache: LocalCache, pin: string): Promise<string> {
  const env = await cache.get<Envelope>('pin');
  const salt = await cache.get<string>('pin:salt');
  if (!env || typeof salt !== 'string') throw new PinError(0);
  try {
    const pw = await open<unknown>(await deriveKey(pin, fromB64url(salt)), env, AAD);
    if (typeof pw !== 'string') throw new DecryptError();
    await cache.set('pin:fails', 0);
    return pw;
  } catch (e) {
    if (!(e instanceof DecryptError)) throw e;
    const fails = ((await cache.get<number>('pin:fails')) ?? 0) + 1;
    if (fails >= PIN_MAX_FAILS) {
      await clearPin(cache);
      throw new PinError(0);
    }
    await cache.set('pin:fails', fails);
    throw new PinError(PIN_MAX_FAILS - fails);
  }
}
