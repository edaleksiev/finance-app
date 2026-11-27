import { useEffect, useState } from 'preact/hooks';

export interface Route {
  name: string;
  params: Record<string, string>;
  /** parsed `?a=b` part of the hash */
  query: Record<string, string>;
}

const SPACE_PAGES = new Set(['tx', 'add', 'categories', 'debts', 'recurring', 'currency']);
const TOP = new Set(['lock', 'setup', 'join', 'overview', 'spaces', 'settings', 'people', 'import', 'dashboard', 'transactions', 'calendar', 'reports', 'more']);

export function parseRoute(hash: string): Route {
  const [path, qs = ''] = hash.split('?', 2);
  const query: Record<string, string> = {};
  let parts: string[];
  try {
    parts = path.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    for (const [k, v] of new URLSearchParams(qs)) query[k] = v;
  } catch {
    return { name: 'home', params: {}, query: {} };
  }
  const [a, b, c] = parts;
  if (a === 's' && b) {
    if (parts.length === 2) return { name: 'dashboard', params: { spaceId: b }, query };
    if (parts.length === 3 && SPACE_PAGES.has(c)) return { name: c, params: { spaceId: b }, query };
  }
  if (parts.length === 1 && TOP.has(a)) return { name: a, params: {}, query };
  if (parts.length === 2 && a === 'reports' && b === 'print') return { name: 'reportsPrint', params: {}, query };
  return { name: 'home', params: {}, query: {} };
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
