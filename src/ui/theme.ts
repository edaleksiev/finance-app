import { deviceCache, getState } from './store';

export type Theme = 'light' | 'dark';
const KEY = 'ui:theme';
let current: Theme = 'light';
/** set once the user (or a setTheme call) chose; a slower stored-value read never overrides it */
let touched = false;

function apply(t: Theme): void {
  current = t;
  document.documentElement.setAttribute('data-theme', t);
}

/** Device storage may be used only after the device type was chosen, and only on a trusted device. */
function storage() {
  const s = getState();
  return s.configured && s.settings.mode === 'trusted' ? deviceCache() : null;
}

export function getTheme(): Theme {
  return current;
}

/** Re-reads the stored preference (trusted, configured device only). Called again when the mode is chosen. */
export async function syncThemeFromDevice(): Promise<void> {
  const dc = storage();
  if (!dc) return;
  try {
    const v = await dc.get<unknown>(KEY);
    if (!touched && (v === 'light' || v === 'dark')) apply(v);
  } catch {
    /* storage unavailable: keep current */
  }
}

/** Applies the default, then the stored preference when allowed. No system-preference switching. */
export async function initTheme(): Promise<void> {
  apply(current);
  await syncThemeFromDevice();
}

/** Applies at once; persists only on a configured trusted device (otherwise in memory). */
export async function setTheme(t: Theme): Promise<void> {
  touched = true;
  apply(t);
  const dc = storage();
  if (!dc) return;
  try {
    await dc.set(KEY, t);
  } catch {
    /* preference simply isn't remembered */
  }
}

export function resetThemeForTests(): void {
  touched = false;
  current = 'light';
}
