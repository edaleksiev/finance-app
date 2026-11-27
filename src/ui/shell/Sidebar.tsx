import { t } from '../../i18n';
import type { NavEntry, NavGroup } from './nav';
import { NavItem } from './NavItem';

export const SIDEBAR_ID = 'app-sidebar';

/** Desktop: always expanded. Tablet: icon rail unless expanded from the top bar. */
export function Sidebar(p: { groups: NavGroup[]; rail: boolean; onChoose: (c: NonNullable<NavEntry['choose']>) => void }) {
  return (
    <aside id={SIDEBAR_ID} class={`sidebar${p.rail ? ' rail' : ''}`}>
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          {t('app.name').slice(0, 1)}
        </span>
        <span class="brand-name">{t('app.name')}</span>
      </div>
      <nav aria-label={t('nav.main')}>
        {p.groups.map((g) => (
          <div key={g.key} class="nav-group">
            <div class="nav-group-label">{g.label}</div>
            <ul>
              {g.items.map((e) => (
                <li key={e.key}>
                  <NavItem e={e} class="nav-item" onChoose={p.onChoose} tooltip={p.rail} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}
