import { getLang, t } from '../i18n';

/** Display dates in the app language; ISO dates are calendar days, so they are formatted in UTC. */
export const locale = () => (getLang() === 'tr' ? 'tr-TR' : 'en-GB');
export const utc = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
export const fmtDate = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale(), { ...o, timeZone: 'UTC' }).format(utc(iso));
export const dayMonth = (iso: string) => fmtDate(iso, { day: 'numeric', month: 'short' });
export const monthYear = (iso: string) => fmtDate(iso, { month: 'long', year: 'numeric' });

/** Label of a period: the month for calendar months, otherwise the pay-period range. */
export function periodLabel(per: { start: string; end: string }, startDay: number): string {
  return startDay <= 1 ? monthYear(per.start) : t('dash.payPeriod', { range: `${dayMonth(per.start)} – ${dayMonth(per.end)}` });
}
