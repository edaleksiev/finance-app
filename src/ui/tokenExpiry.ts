/** The admin is warned this many days before the access token expires. */
export const TOKEN_WARN_DAYS = 30;
const DAY = 86_400_000;

/** GitHub sends "YYYY-MM-DD HH:MM:SS UTC"; also accepts ISO strings. NaN if unparsable. */
export function parseExpiry(s: string): number {
  const direct = Date.parse(s);
  if (!Number.isNaN(direct)) return direct;
  return Date.parse(s.replace(' UTC', 'Z').replace(' ', 'T'));
}

/** Whole days from now until `ms` (rounded up; 0 or less = expired). */
export function daysUntil(ms: number, now = Date.now()): number {
  return Math.ceil((ms - now) / DAY);
}
