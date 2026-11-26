import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { importRawAesKey } from './aead';

/** Recovery phrase: 24 English BIP39 words encoding 32 bytes of entropy, used directly as a raw AES-256-GCM key. */
const ENTROPY_BYTES = 32;
const WORDS = 24;

function normalize(phrase: string): string {
  return phrase.trim().toLowerCase().split(/\s+/).join(' ');
}

export async function newRecovery(): Promise<{ phrase: string; key: CryptoKey }> {
  const entropy = globalThis.crypto.getRandomValues(new Uint8Array(ENTROPY_BYTES));
  const phrase = entropyToMnemonic(entropy, wordlist);
  const key = await importRawAesKey(entropy, false);
  entropy.fill(0);
  return { phrase, key };
}

/** Rebuild the recovery key from a phrase. Throws Error('invalid phrase') on wrong words/count/checksum. */
export async function recoveryKey(phrase: string): Promise<CryptoKey> {
  let entropy: Uint8Array;
  try {
    const norm = normalize(typeof phrase === 'string' ? phrase : '');
    if (norm.split(' ').length !== WORDS) throw 0;
    entropy = mnemonicToEntropy(norm, wordlist);
    if (entropy.length !== ENTROPY_BYTES) throw 0;
  } catch {
    throw new Error('invalid phrase');
  }
  const key = await importRawAesKey(entropy, false);
  entropy.fill(0);
  return key;
}
