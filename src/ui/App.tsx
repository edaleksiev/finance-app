import { useEffect } from 'preact/hooks';
import { t } from '../i18n';
import { go, useRoute } from './router';
import { useApp } from './store';
import { Home } from './screens/Home';
import { Join } from './screens/Join';
import { Lock, ModeChoice } from './screens/Lock';
import { Setup } from './screens/Setup';

const OPEN = new Set(['lock', 'setup', 'join']);

export function App() {
  const app = useApp();
  const route = useRoute();
  const signedIn = !!app.session;
  const locked = !signedIn && !OPEN.has(route.name);
  const leave = signedIn && OPEN.has(route.name) && !(app.onboarding && route.name === 'setup');

  useEffect(() => {
    if (locked && app.configured) go('/lock');
    else if (leave) go('/');
  }, [locked, leave, app.configured]);

  let body;
  if (!signedIn && !app.configured) body = <ModeChoice />; // device type first, then the requested route
  else if (leave) body = <Home />;
  else if (locked || route.name === 'lock') body = <Lock />;
  else if (route.name === 'setup') body = <Setup />;
  else if (route.name === 'join') body = <Join />;
  else body = <Home />; // later tasks add the other screens

  return (
    <>
      {app.notice ? (
        <div class="notice" role="status">
          {t(app.notice)} <button type="button" onClick={app.dismissNotice}>{t('common.dismiss')}</button>
        </div>
      ) : null}
      {body}
    </>
  );
}
