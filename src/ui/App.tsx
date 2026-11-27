import { useEffect, useState } from 'preact/hooks';
import { t, type MsgKey } from '../i18n';
import { resolveScope, useBreakpoint } from './hooks';
import { Empty } from './kit/Empty';
import { MoreList } from './shell/MoreSheet';
import { Shell, useShellNav } from './shell/Shell';
import { SpaceChooser } from './shell/SpaceChooser';
import type { NavEntry } from './shell/nav';
import { userSpaceIds } from './ctx';
import { Categories } from './screens/Categories';
import { Currency } from './screens/Currency';
import { Dashboard } from './screens/Dashboard';
import { People } from './screens/People';
import { Settings } from './screens/Settings';
import { go, useRoute } from './router';
import { setScope, useApp } from './store';
import { Debts } from './screens/Debts';
import { Import } from './screens/Import';
import { Join } from './screens/Join';
import { Lock, ModeChoice } from './screens/Lock';
import { Recurring } from './screens/Recurring';
import { Setup } from './screens/Setup';
import { Transactions } from './screens/Transactions';
import { Calendar } from './screens/Calendar';
import { Reports } from './screens/Reports';
import { ReportPrint } from './screens/ReportPrint';

const OPEN = new Set(['lock', 'setup', 'join']);

/** Top-bar title per route. */
const TITLES: Record<string, MsgKey> = {
  dashboard: 'nav.dashboard',
  transactions: 'nav.transactions',
  calendar: 'nav.calendar',
  reports: 'nav.reports',
  debts: 'nav.loans',
  recurring: 'nav.recurring',
  currency: 'nav.currency',
  categories: 'nav.categories',
  people: 'nav.family',
  import: 'import.title',
  settings: 'nav.settings',
  more: 'nav.more',
};

/** #/more: the phone "More" list as a page. */
function MorePage() {
  const nav = useShellNav({});
  const bp = useBreakpoint();
  const [choice, setChoice] = useState<NonNullable<NavEntry['choose']> | null>(null);
  if (!nav) return null;
  return (
    <>
      <MoreList groups={nav.groups} onChoose={setChoice} />
      <SpaceChooser phone={bp === 'phone'} choice={choice} engine={nav.ctx.engine} onClose={() => setChoice(null)} />
    </>
  );
}

export function App() {
  const app = useApp();
  const route = useRoute();
  const signedIn = !!app.session;
  const locked = !signedIn && !OPEN.has(route.name);
  // old entry points (space switcher, admin overview, per-space dashboard) now all land on the dashboard
  const rootLike = signedIn && (route.name === 'home' || route.name === 'spaces' || route.name === 'overview' || (route.name === 'dashboard' && !!route.params.spaceId));
  const admin = app.session?.role === 'admin';
  const leave = signedIn && OPEN.has(route.name) && !(app.onboarding && route.name === 'setup');

  const spaceOk = !!app.session && userSpaceIds(app.session).includes(route.params.spaceId ?? '');
  // a per-space page of a space the user does not hold (or an unknown route) goes to the dashboard
  const strayed = signedIn && !!route.params.spaceId && route.name !== 'dashboard' && !spaceOk;

  useEffect(() => {
    if (route.name === 'dashboard' && route.params.spaceId && spaceOk) setScope({ kind: 'space', spaceId: route.params.spaceId });
    // old per-space add form and list: scope to that space, then the transactions page (form open for add)
    if ((route.name === 'add' || route.name === 'tx') && spaceOk) {
      setScope({ kind: 'space', spaceId: route.params.spaceId });
      const qs = new URLSearchParams();
      if (route.name === 'add') qs.set('add', '1');
      if (route.query.category) qs.set('category', route.query.category);
      const s = qs.toString();
      go('/transactions' + (s ? '?' + s : ''));
    }
  }, [route.name, route.params.spaceId, spaceOk, route.query.category]);

  useEffect(() => {
    if (locked && app.configured) go('/lock');
    else if (signedIn && (route.name === 'people' || route.name === 'import') && !admin) go('/');
    else if (leave || rootLike || strayed) go('/dashboard');
  }, [locked, leave, rootLike, strayed, app.configured, signedIn, route.name, admin]);

  const scopeIds = app.session ? resolveScope(app.scope, app.session).spaceIds : [];
  let body;
  let shell = signedIn && !leave;
  if (!signedIn && !app.configured) body = <ModeChoice />; // device type first, then the requested route
  else if (leave) body = null; // the effect above routes on
  else if (locked || route.name === 'lock') body = <Lock />;
  else if (route.name === 'setup') body = <Setup />;
  else if (route.name === 'join') body = <Join />;
  else if (route.name === 'dashboard' && !route.params.spaceId) body = <Dashboard />;
  else if (route.name === 'transactions') body = scopeIds.length > 0 ? <Transactions key={scopeIds.join(',')} /> : <Empty icon="transactions" text={t('home.noSpaces')} />;
  else if (route.name === 'calendar') body = scopeIds.length > 0 ? <Calendar key={scopeIds.join(',')} /> : <Empty icon="calendar" text={t('home.noSpaces')} />;
  else if (route.name === 'reports') body = scopeIds.length > 0 ? <Reports key={scopeIds.join(',')} /> : <Empty icon="reports" text={t('home.noSpaces')} />;
  else if (route.name === 'reportsPrint') {
    body = scopeIds.length > 0 ? <ReportPrint key={scopeIds.join(',')} /> : <Empty icon="reports" text={t('home.noSpaces')} />;
    shell = false; // print layout: no navigation around it
  } else if (route.name === 'more') body = <MorePage />;
  else if (route.name === 'categories' && spaceOk) body = <Categories key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'debts' && spaceOk) body = <Debts key={route.params.spaceId + (route.query.id ?? '')} spaceId={route.params.spaceId} debtId={route.query.id} />;
  else if (route.name === 'recurring' && spaceOk) body = <Recurring key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'currency' && spaceOk) body = <Currency key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'settings') body = <Settings />;
  else if (route.name === 'people') body = admin ? <People /> : null; // members are redirected by the effect
  else if (route.name === 'import') body = admin ? <Import /> : null;
  else body = null; // redirecting to the dashboard (old entry points, unknown routes, spaces the user does not hold)
  if (locked || route.name === 'lock' || route.name === 'setup' || route.name === 'join' || body === null) shell = false;

  const notices = (
    <>
      {app.notice ? (
        <div class="notice" role="status">
          {t(app.notice)} <button type="button" onClick={app.dismissNotice}>{t('common.dismiss')}</button>
        </div>
      ) : null}
      {app.tokenWarning && signedIn && route.name !== 'settings' ? ( // Settings shows its own warning
        <div class="notice" role="status">
          {app.tokenWarning.days <= 0 ? t('settings.tokenExpired') : t('settings.tokenExpires', { n: app.tokenWarning.days, date: app.tokenWarning.date })}{' '}
          <a href="#/settings">{t('app.tokenSettingsLink')}</a>{' '}
          <button type="button" onClick={app.dismissTokenWarning}>{t('common.dismiss')}</button>
        </div>
      ) : null}
    </>
  );
  if (shell) {
    const title = t(TITLES[route.name] ?? 'nav.dashboard');
    return (
      <Shell title={title}>
        {notices}
        {body}
      </Shell>
    );
  }
  return (
    <>
      {notices}
      {body}
    </>
  );
}
