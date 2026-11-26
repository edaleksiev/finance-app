import { describe, expect, it } from 'vitest';
import { newRecovery, recoveryKey } from '../../src/crypto/recovery';
import { open, seal } from '../../src/crypto/aead';
import { wordlist } from '@scure/bip39/wordlists/english.js';

describe('recovery', () => {
  it('phrase has 24 English words', async () => {
    const { phrase } = await newRecovery();
    const words = phrase.split(' ');
    expect(words).toHaveLength(24);
    for (const w of words) expect(wordlist).toContain(w);
  });

  it('recoveryKey(phrase) opens what newRecovery().key sealed', async () => {
    const { phrase, key } = await newRecovery();
    const env = await seal(key, { master: 'k' }, 'recovery');
    const k2 = await recoveryKey(phrase);
    expect(await open(k2, env, 'recovery')).toEqual({ master: 'k' });
  });

  it('normalizes case and whitespace', async () => {
    const { phrase, key } = await newRecovery();
    const env = await seal(key, 7, 'recovery');
    const messy = '  ' + phrase.toUpperCase().split(' ').join(' \n\t ') + ' ';
    expect(await open(await recoveryKey(messy), env, 'recovery')).toBe(7);
  });

  it('one changed word throws invalid phrase', async () => {
    const { phrase } = await newRecovery();
    const words = phrase.split(' ');
    const idx = wordlist.indexOf(words[5]);
    words[5] = wordlist[(idx + 1) % wordlist.length];
    await expect(recoveryKey(words.join(' '))).rejects.toThrow('invalid phrase');
  });

  it('wrong word count or unknown words throw invalid phrase', async () => {
    const { phrase } = await newRecovery();
    const words = phrase.split(' ');
    await expect(recoveryKey(words.slice(0, 12).join(' '))).rejects.toThrow('invalid phrase');
    await expect(recoveryKey(words.slice(0, 23).join(' '))).rejects.toThrow('invalid phrase');
    await expect(recoveryKey('')).rejects.toThrow('invalid phrase');
    await expect(recoveryKey([...words.slice(0, 23), 'notaword'].join(' '))).rejects.toThrow('invalid phrase');
  });

  it('valid 12-word phrase (128-bit) is rejected', async () => {
    const twelve = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    await expect(recoveryKey(twelve)).rejects.toThrow('invalid phrase');
  });
});
