import { useEffect, useState } from 'preact/hooks';

export interface Route {
  name: string;
  params: Record<string, string>;
}

const SPACE_PAGES = new Set(['tx', 'add', 'categories', 'debts', 'recurring', 'currency']);
const TOP = new Set(['lock', 'setup', 'join', 'overview', 'settings', 'people', 'import']);

export function parseRoute(hash: string): Route {
  let parts: string[];
  try {
    parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return { name: 'home', params: {} };
  }
  const [a, b, c] = parts;
  if (a === 's' && b) {
    if (parts.length === 2) return { name: 'dashboard', params: { spaceId: b } };
    if (parts.length === 3 && SPACE_PAGES.has(c)) return { name: c, params: { spaceId: b } };
  }
  if (parts.length === 1 && TOP.has(a)) return { name: a, params: {} };
  return { name: 'home', params: {} };
}

export function go(path: string): void {
  const h = '#' + (path.startsWith('/') ? path : '/' + path);
  if (location.hash !== h) location.hash = h;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    window.addEventListener('hashchange', on);
    on();
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
