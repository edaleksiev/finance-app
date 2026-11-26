export type Currency = string;
export type Minor = number;

export interface NumberFormat {
  decimal: ',' | '.';
  group: '.' | ',' | ' ' | '';
}
export const DEFAULT_FORMAT: NumberFormat = { decimal: ',', group: '.' };

/** Valid grouped integer part: 1-3 digits then groups of exactly 3. */
function groupedInt(s: string, sep: string): string | null {
  const parts = s.split(sep);
  // a first group starting with 0 ("0,500", "0.123,45") is never thousands grouping
  if (!/^\d{1,3}$/.test(parts[0]) || (parts.length > 1 && parts[0].startsWith('0'))) return null;
  for (let i = 1; i < parts.length; i++) if (!/^\d{3}$/.test(parts[i])) return null;
  return parts.join('');
}

function toMinor(int: string, frac: string): Minor | null {
  const v = Number(int || '0') * 100 + Number((frac + '00').slice(0, 2));
  return Number.isSafeInteger(v) ? v : null;
}

/** Parse user input (either comma or dot decimals) into integer minor units; null if invalid. */
export function parseAmount(input: string): Minor | null {
  const s = input.trim();
  if (!s || !/^[0-9.,]+$/.test(s) || !/\d/.test(s)) return null;
  const lc = s.lastIndexOf(',');
  const ld = s.lastIndexOf('.');
  const hasC = lc >= 0;
  const hasD = ld >= 0;

  if (hasC && hasD) {
    const decSep = lc > ld ? ',' : '.';
    const grpSep = decSep === ',' ? '.' : ',';
    const at = s.lastIndexOf(decSep);
    const frac = s.slice(at + 1);
    if (!/^\d{1,2}$/.test(frac)) return null;
    const int = groupedInt(s.slice(0, at), grpSep);
    return int === null ? null : toMinor(int, frac);
  }
  if (!hasC && !hasD) return toMinor(s, '');

  const sep = hasC ? ',' : '.';
  const count = s.split(sep).length - 1;
  if (count > 1) {
    const int = groupedInt(s, sep);
    return int === null ? null : toMinor(int, '');
  }
  const [a, b] = s.split(sep);
  if (/^\d{3}$/.test(b)) {
    const int = groupedInt(s, sep);
    return int === null ? null : toMinor(int, '');
  }
  if (/^\d{1,2}$/.test(b)) return toMinor(a, b);
  return null;
}

const SYMBOLS: Record<string, string> = { EUR: '€', TRY: '₺' };

export function formatAmount(v: Minor, cur: Currency, f: NumberFormat = DEFAULT_FORMAT): string {
  const neg = v < 0;
  const abs = Math.abs(Math.round(v));
  const whole = String(Math.floor(abs / 100));
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = f.group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, f.group) : whole;
  return `${neg ? '-' : ''}${grouped}${f.decimal}${frac} ${SYMBOLS[cur] ?? cur}`;
}
