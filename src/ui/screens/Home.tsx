import { useEffect, useState } from 'preact/hooks';
import { t } from '../../i18n';
import { LangSwitch } from '../components/bits';
import { useApp } from '../store';

/** Space switcher: lists the session's spaces. */
export function Home() {
  const app = useApp();
  const [, force] = useState(0);
  useEffect(() => app.engine?.subscribe(() => force((n) => n + 1)), [app.engine]);
  const { session, engine } = app;
  if (!session || !engine) return null;
  const ids = session.keyring.spaceIds().filter((id) => id !== session.keyFile.adminSpaceId);
  return (
    <main class="card">
      <h1>{t('home.title')}</h1>
      <p>{t('home.signedInAs', { name: session.displayName })}</p>
      {ids.length === 0 ? (
        <p>{t('home.noSpaces')}</p>
      ) : (
        <ul class="list">
          {ids.map((id) => (
            <li key={id}>
              <a href={`#/s/${encodeURIComponent(id)}`}>{engine.state(id).meta?.name ?? id}</a>
              <a class="fab" href={`#/s/${encodeURIComponent(id)}/add`} aria-label={`${t('home.add')}: ${engine.state(id).meta?.name ?? id}`}>
                +
              </a>
              <a href={`#/s/${encodeURIComponent(id)}/tx`}>{t('home.list')}</a>
            </li>
          ))}
        </ul>
      )}
      {session.keyFile.adminSpaceId ? <a href="#/overview">{t('dash.overview')}</a> : null}
      <a href="#/settings">{t('settings.title')}</a>
      <div class="row">
        <button type="button" onClick={() => app.lock()}>
          {t('common.lock')}
        </button>
        <LangSwitch lang={app.settings.lang} onChange={app.changeLang} />
      </div>
    </main>
  );
}
