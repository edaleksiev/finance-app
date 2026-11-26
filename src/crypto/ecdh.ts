import { DecryptError, open, seal, type Envelope } from './aead';

/**
 * Public-key sealing (ECIES-style): ephemeral ECDH P-256 → HKDF-SHA256 → AES-GCM 256.
 * HKDF salt = 32 zero bytes; info = UTF-8 "space-key-grant:" + aad. AAD is also bound in the envelope.
 */
const EC: EcKeyGenParams = { name: 'ECDH', namedCurve: 'P-256' };
const HKDF_SALT = new Uint8Array(32);
const INFO_PREFIX = 'space-key-grant:';

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

/** Copy only the public members of an EC JWK (drops `d` and any other extras). */
function publicOnly(jwk: JsonWebKey): JsonWebKey {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

export async function generateKeyPair(): Promise<{ publicJwk: JsonWebKey; privateJwk: JsonWebKey }> {
  const kp = (await subtle().generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair;
  const privateJwk = await subtle().exportKey('jwk', kp.privateKey);
  const publicJwk = publicOnly(await subtle().exportKey('jwk', kp.publicKey));
  return { publicJwk, privateJwk };
}

async function wrapKey(priv: CryptoKey, pub: CryptoKey, aad: string): Promise<CryptoKey> {
  const shared = await subtle().deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const ikm = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: new TextEncoder().encode(INFO_PREFIX + aad) },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function importPublic(jwk: JsonWebKey): Promise<CryptoKey> {
  return subtle().importKey('jwk', publicOnly(jwk), EC, true, []);
}

/** Seal value so only the holder of the private key matching publicJwk can open it. */
export async function sealTo(
  publicJwk: JsonWebKey,
  value: unknown,
  aad: string,
): Promise<{ epk: JsonWebKey; env: Envelope }> {
  const recipient = await importPublic(publicJwk);
  const eph = (await subtle().generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair;
  const key = await wrapKey(eph.privateKey, recipient, aad);
  const env = await seal(key, value, aad);
  const epk = publicOnly(await subtle().exportKey('jwk', eph.publicKey));
  return { epk, env };
}

/** Open a sealTo() result with the recipient's private JWK. Any failure → DecryptError. */
export async function openFrom<T>(
  privateJwk: JsonWebKey,
  sealed: { epk: JsonWebKey; env: Envelope },
  aad: string,
): Promise<T> {
  let key: CryptoKey;
  try {
    if (typeof sealed !== 'object' || sealed === null) throw 0;
    const priv = await subtle().importKey('jwk', privateJwk, EC, false, ['deriveBits']);
    const epk = await importPublic(sealed.epk);
    key = await wrapKey(priv, epk, aad);
  } catch {
    throw new DecryptError();
  }
  return open<T>(key, sealed.env, aad);
}
