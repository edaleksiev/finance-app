import { t } from '../../i18n';
import { Icon } from '../icons';
import type { NavEntry, NavGroup } from './nav';
import { NavItem } from './NavItem';

const TAB_KEYS = new Set(['dashboard', 'transactions', 'calendar']);

/** Phone: Dashboard, Transactions, centre "+", Calendar, More. */
export function BottomTabs(p: { groups: NavGroup[]; moreOpen: boolean; moreCurrent: boolean; onAdd: () => void; onMore: () => void; onChoose: (c: NonNullable<NavEntry['choose']>) => void }) {
  const items = p.groups.flatMap((g) => g.items).filter((e) => TAB_KEYS.has(e.key));
  const tab = (key: string) => {
    const e = items.find((x) => x.key === key);
    return e ? <NavItem e={e} class="tab" onChoose={p.onChoose} /> : null;
  };
  return (
    <nav class="tabbar" aria-label={t('nav.tabs')}>
      {tab('dashboard')}
      {tab('transactions')}
      <button type="button" class="tab tab-add" aria-label={t('home.add')} onClick={p.onAdd}>
        <span class="tab-add-circle">
          <Icon name="plus" size={26} />
        </span>
      </button>
      {tab('calendar')}
      <button
        type="button"
        class={`tab${p.moreOpen || p.moreCurrent ? ' active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={p.moreOpen}
        aria-current={p.moreCurrent ? 'page' : undefined}
        onClick={p.onMore}
      >
        <Icon name="more" />
        <span class="nav-label">{t('nav.more')}</span>
      </button>
    </nav>
  );
}
