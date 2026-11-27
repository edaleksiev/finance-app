import { render } from 'preact';
import { App } from './App';
import { registerServiceWorker } from './registerSw';
import { initTheme } from './theme';
import './styles/tokens.css';
import './styles/base.css';
import './styles/kit.css';
import './styles/shell.css';
import './styles/screens.css';
import './styles/print.css';

void initTheme();
render(<App />, document.getElementById('app')!);
registerServiceWorker();

// Dev-only demo data: `?dev-memory-remote&dev-seed[=member]`. Statically false in production builds,
// so the dynamic import and the seed module are dropped there.
if (import.meta.env.DEV) {
  const q = new URLSearchParams(location.search);
  if (q.has('dev-memory-remote') && q.has('dev-seed')) {
    void import('./devSeed').then((m) => m.runDevSeed(q.get('dev-seed') === 'member' ? 'member' : 'admin')).catch((e: unknown) => {
      console.error('dev seed failed', e);
    });
  }
}
