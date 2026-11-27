import { render } from 'preact';
import { App } from './App';
import { registerServiceWorker } from './registerSw';
import { initTheme } from './theme';
import './styles/tokens.css';
import './styles/base.css';
import './styles/kit.css';

void initTheme();
render(<App />, document.getElementById('app')!);
registerServiceWorker();
