import { useEffect } from 'preact/hooks';
import { t } from '../i18n';
import { userSpaceIds } from './ctx';
import { Categories } from './screens/Categories';
import { Currency } from './screens/Currency';
import { Dashboard } from './screens/Dashboard';
import { Overview } from './screens/Overview';
import { People } from './screens/People';
import { Settings } from './screens/Settings';
import { go, useRoute } from './router';
import { useApp } from './store';
import { Home } from './screens/Home';
import { Debts } from './screens/Debts';
import { Import } from './screens/Import';
import { Join } from './screens/Join';
import { Lock, ModeChoice } from './screens/Lock';
import { QuickAdd } from './screens/QuickAdd';
import { Recurring } from './screens/Recurring';
import { Setup } from './screens/Setup';
import { TxList } from './screens/TxList';

const OPEN = new Set(['lock', 'setup', 'join']);

export function App() {
  const app = useApp();
  const route = useRoute();
  const signedIn = !!app.session;
  const locked = !signedIn && !OPEN.has(route.name);
  const first = app.session ? userSpaceIds(app.session)[0] : undefined;
  const rootLike = signedIn && route.name === 'home';
  const admin = app.session?.role === 'admin';
  const leave = signedIn && OPEN.has(route.name) && !(app.onboarding && route.name === 'setup');

  useEffect(() => {
    if (locked && app.configured) go('/lock');
    else if (signedIn && (route.name === 'people' || route.name === 'import') && !admin) go('/');
    else if (leave || (rootLike && first)) go(first ? `/s/${encodeURIComponent(first)}` : '/');
  }, [locked, leave, rootLike, first, app.configured, signedIn, route.name, admin]);

  const spaceOk = !!app.session && userSpaceIds(app.session).includes(route.params.spaceId ?? '');
  let body;
  if (!signedIn && !app.configured) body = <ModeChoice />; // device type first, then the requested route
  else if (leave) body = null; // the effect above routes on
  else if (locked || route.name === 'lock') body = <Lock />;
  else if (route.name === 'setup') body = <Setup />;
  else if (route.name === 'join') body = <Join />;
  else if (route.name === 'add' && spaceOk) body = <QuickAdd spaceId={route.params.spaceId} />;
  else if (route.name === 'tx' && spaceOk) body = <TxList key={route.params.spaceId} spaceId={route.params.spaceId} initialCategory={route.query.category} />;
  else if (route.name === 'dashboard' && spaceOk) body = <Dashboard key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'categories' && spaceOk) body = <Categories key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'debts' && spaceOk) body = <Debts key={route.params.spaceId + (route.query.id ?? '')} spaceId={route.params.spaceId} debtId={route.query.id} />;
  else if (route.name === 'recurring' && spaceOk) body = <Recurring key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'currency' && spaceOk) body = <Currency key={route.params.spaceId} spaceId={route.params.spaceId} />;
  else if (route.name === 'settings') body = <Settings />;
  else if (route.name === 'people') body = admin ? <People /> : null; // members are redirected by the effect
  else if (route.name === 'import') body = admin ? <Import /> : null;
  else if (route.name === 'overview') body = <Overview />;
  else if (rootLike && first) body = null; // redirecting to the first space
  else body = <Home />; // space switcher; later tasks add the other screens

  return (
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
      {body}
    </>
  );
}
