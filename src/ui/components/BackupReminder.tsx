import { useEffect, useState } from 'preact/hooks';
import { todayISO } from '../../core/period';
import { t } from '../../i18n';
import { deviceCache, getState, useApp } from '../store';

export const LAST_BACKUP_KEY = 'ui:lastBackup';
export const BACKUP_DUE_DAYS = 31;

const dayNum = (iso: string) => Date.parse(iso + 'T00:00:00Z') / 86_400_000;

/** Trusted devices only. The first check seeds the date, so a fresh install is not nagged at once. */
export function useBackupDue(): boolean {
  const app = useApp();
  const [due, setDue] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      const dc = getState().settings.mode === 'trusted' ? deviceCache() : null;
      if (!dc || !getState().session) return;
      try {
        const last = await dc.get<string>(LAST_BACKUP_KEY);
        const today = todayISO();
        if (typeof last !== 'string' || Number.isNaN(Date.parse(last + 'T00:00:00Z'))) {
          await dc.set(LAST_BACKUP_KEY, today);
          return;
        }
        if (live) setDue(dayNum(today) - dayNum(last) > BACKUP_DUE_DAYS);
      } catch {
        /* storage unavailable: no reminder */
      }
    })();
    return () => {
      live = false;
    };
  }, [app.session, app.settings.mode]);
  return due;
}

export async function markBackupDone(): Promise<void> {
  try {
    await deviceCache()?.set(LAST_BACKUP_KEY, todayISO());
  } catch {
    /* storage unavailable */
  }
}
export function BackupReminder() {
  const due = useBackupDue();
  if (!due) return null;
  return (
    <p class="note" role="status">
      {t('backup.reminder')} <a href="#/settings">{t('backup.reminderLink')}</a>
    </p>
  );
}
