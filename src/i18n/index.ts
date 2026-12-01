import { en } from './en';
import { tr } from './tr';

export type Lang = 'en' | 'tr';
export type MsgKey = keyof typeof en;

const dicts: Record<Lang, Record<MsgKey, string>> = { en, tr };
let lang: Lang = 'en';

export function setLang(l: Lang): void {
  lang = l === 'tr' ? 'tr' : 'en';
}

export function getLang(): Lang {
  return lang;
}

/** Translate with `{var}` interpolation. */
export function t(key: MsgKey, vars?: Record<string, string | number>): string {
  const s = dicts[lang][key] ?? en[key];
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
}

/** Count message: English uses the `<key>.one` text for exactly 1 when it exists (Turkish keeps one form after numbers). */
export function tn(key: MsgKey, n: number, vars?: Record<string, string | number>): string {
  const one = `${key}.one` as MsgKey;
  return t(lang === 'en' && n === 1 && one in en ? one : key, { ...vars, n });
}
