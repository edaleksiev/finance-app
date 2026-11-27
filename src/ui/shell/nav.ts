import type { ID } from '../../domain/types';
import { t, type MsgKey } from '../../i18n';
import type { IconName } from '../icons';
import type { ScreenEngine } from '../ctx';

/** Existing per-space screens (`#/s/:spaceId/<page>`). */
export type SpacePage = 'debts' | 'recurring' | 'currency' | 'categories' | 'add';

export type NavKey =
  | 'dashboard' | 'transactions' | 'calendar' | 'reports' | 'loans' | 'recurring' | 'currency' | 'family' | 'categories' | 'settings';

export interface NavEntry {
  key: NavKey;
  label: string;
  icon: IconName;
  active: boolean;
  /** a plain link; absent when the space has to be chosen first (then `choose` is set) */
  href?: string;
  choose?: { page: SpacePage; spaceIds: ID[] };
}

export interface NavGroup {
  key: 'overview' | 'financial' | 'management';
  label: string;
  items: NavEntry[];
}

const ACTIVE: Record<NavKey, string[]> = {
  dashboard: ['dashboard'],
  transactions: ['transactions', 'tx', 'add'],
  calendar: ['calendar'],
  reports: ['reports', 'reportsPrint'],
  loans: ['debts'],
  recurring: ['recurring'],
  currency: ['currency'],
  family: ['people', 'import'],
  categories: ['categories'],
  settings: ['settings'],
};

export const spaceHref = (spaceId: ID, page: SpacePage) => `#/s/${encodeURIComponent(spaceId)}/${page}`;

/** Link to the page of the only candidate space, or ask which one; undefined without any candidate. */
export function spaceTarget(page: SpacePage, spaceIds: ID[]): Pick<NavEntry, 'href' | 'choose'> | undefined {
  if (spaceIds.length === 0) return undefined;
  if (spaceIds.length === 1) return { href: spaceHref(spaceIds[0], page) };
  return { choose: { page, spaceIds } };
}

/** Spaces of the scope that hold more than one currency (Currency screen is only meaningful there). */
export function multiCurrency(engine: ScreenEngine, spaceIds: ID[]): ID[] {
  return spaceIds.filter((id) => (engine.state(id).meta?.currencies.length ?? 0) > 1);
}

export function buildNav(o: { routeName: string; admin: boolean; scopeIds: ID[]; engine: ScreenEngine }): NavGroup[] {
  const item = (key: NavKey, label: MsgKey, icon: IconName, target: Pick<NavEntry, 'href' | 'choose'> | undefined): NavEntry[] =>
    target ? [{ key, label: t(label), icon, active: ACTIVE[key].includes(o.routeName), ...target }] : [];
  return [
    {
      key: 'overview',
      label: t('nav.groupOverview'),
      items: [
        ...item('dashboard', 'nav.dashboard', 'dashboard', { href: '#/dashboard' }),
        ...item('transactions', 'nav.transactions', 'transactions', { href: '#/transactions' }),
        ...item('calendar', 'nav.calendar', 'calendar', { href: '#/calendar' }),
        ...item('reports', 'nav.reports', 'reports', { href: '#/reports' }),
      ],
    },
    {
      key: 'financial',
      label: t('nav.groupFinancial'),
      items: [
        ...item('loans', 'nav.loans', 'loans', spaceTarget('debts', o.scopeIds)),
        ...item('recurring', 'nav.recurring', 'recurring', spaceTarget('recurring', o.scopeIds)),
        ...item('currency', 'nav.currency', 'currency', spaceTarget('currency', multiCurrency(o.engine, o.scopeIds))),
      ],
    },
    {
      key: 'management',
      label: t('nav.groupManagement'),
      items: [
        ...(o.admin ? item('family', 'nav.family', 'people', { href: '#/people' }) : []),
        ...item('categories', 'nav.categories', 'categories', spaceTarget('categories', o.scopeIds)),
        ...item('settings', 'nav.settings', 'settings', { href: '#/settings' }),
      ],
    },
  ].filter((g) => g.items.length > 0) as NavGroup[];
}
