import { describe, it, expect } from 'vitest';
import { en } from '../../src/i18n/en';
import { tr } from '../../src/i18n/tr';
import { setLang, t } from '../../src/i18n';

describe('i18n', () => {
  it('en and tr have identical key sets', () => {
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
  });
  it('no empty values', () => {
    for (const d of [en, tr]) for (const [k, v] of Object.entries(d)) expect(v.trim(), k).not.toBe('');
  });
  it('same {placeholders} in both languages', () => {
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect(ph(tr[k]), k).toEqual(ph(en[k]));
  });
  it('interpolates and switches language', () => {
    setLang('en');
    expect(t('lock.pinWrong', { n: 3 })).toBe('Wrong PIN. 3 tries left.');
    setLang('tr');
    expect(t('lock.pinWrong', { n: 3 })).toContain('3');
    setLang('en');
  });
});
