import { todayISO } from '../core/period';

/** Starts a file download of `blob` (object URL + temporary link) and revokes the URL afterwards. */
export const REVOKE_DELAY_MS = 10_000;

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

export const backupName = (kind: 'readable' | 'encrypted' | 'excel', date = todayISO()): string =>
  kind === 'readable' ? `finance-backup-${date}.json` : kind === 'encrypted' ? `finance-backup-${date}.enc.json` : `finance-${date}.xlsx`;

/** Excel file of a report range. */
export const reportName = (from: string, to: string): string => `finance-report-${from}_${to}.xlsx`;
