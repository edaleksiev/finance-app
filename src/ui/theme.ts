import { deviceCache } from './store';

export type Theme = 'light' | 'dark';
const KEY = 'ui:theme';
let current: Theme = 'light';

function apply(t: Theme): void {
  current = t;
  document.documentElement.setAttribute('data-theme', t);
}

export function getTheme(): Theme {
  return current;
}

/** Applies the stored preference (trusted device only); light by default. No system-preference switching. */
export async function initTheme(): Promise<void> {
  apply(current);
  const dc = deviceCache();
  if (!dc) return;
  try {
    const v = await dc.get<unknown>(KEY);
    if (v === 'light' || v === 'dark') apply(v);
  } catch {
    /* storage unavailable: keep default */
  }
}

/** Applies at once; persists only on a trusted device (ephemeral mode keeps it in memory). */
export async function setTheme(t: Theme): Promise<void> {
  apply(t);
  const dc = deviceCache();
  if (!dc) return;
  try {
    await dc.set(KEY, t);
  } catch {
    /* preference simply isn't remembered */
  }
}
