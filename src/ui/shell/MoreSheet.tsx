import { t } from '../../i18n';
import { Icon } from '../icons';
import { Sheet } from '../kit/Sheet';
import { lock, refresh, useApp } from '../store';
import { lastSyncedText } from './TopBar';
import type { NavEntry, NavGroup } from './nav';
import { NavItem } from './NavItem';

const MORE_KEYS = ['reports', 'loans', 'recurring', 'currency', 'family', 'categories', 'settings'];

/** Phone "More": every item that has no tab of its own, then Lock. Also the body of the #/more page. */
export function MoreList(p: { groups: NavGroup[]; onChoose: (c: NonNullable<NavEntry['choose']>) => void; onNavigate?: () => void }) {
  const app = useApp();
  const all = p.groups.flatMap((g) => g.items);
  const items = MORE_KEYS.map((k) => all.find((e) => e.key === k)).filter((e): e is NavEntry => !!e);
  return (
    <ul class="more-list">
      {items.map((e) => (
        <li key={e.key}>
          <NavItem e={e} class="more-item" onChoose={p.onChoose} onNavigate={p.onNavigate} />
        </li>
      ))}
      <li>
        <button type="button" class="more-item" aria-busy={!!app.refreshing} onClick={() => void refresh()}>
          <Icon name="refresh" />
          <span class="nav-label">{t('sync.refresh')}</span>
        </button>
        <div class="more-synced">{lastSyncedText(app.lastSyncedAt)}</div>
      </li>
      <li>
        <button type="button" class="more-item" onClick={() => lock()}>
          <Icon name="lock" />
          <span class="nav-label">{t('common.lock')}</span>
        </button>
      </li>
    </ul>
  );
}

export function MoreSheet(p: { open: boolean; onClose: () => void; groups: NavGroup[]; onChoose: (c: NonNullable<NavEntry['choose']>) => void }) {
  return (
    <Sheet open={p.open} title={t('nav.more')} onClose={p.onClose}>
      <MoreList groups={p.groups} onNavigate={p.onClose} onChoose={(c) => {
          p.onClose();
          p.onChoose(c);
        }} />
    </Sheet>
  );
}
