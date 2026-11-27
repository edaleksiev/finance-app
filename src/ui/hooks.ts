import { useEffect, useState } from 'preact/hooks';
import type { ID } from '../domain/types';
import { userSpaceIds, type ScreenSession } from './ctx';
import { deviceCache, getState, useApp, type Scope } from './store';

export type Breakpoint = 'phone' | 'tablet' | 'desktop';

/** phone < 700 px, tablet 700–1099 px, desktop >= 1100 px (same limits as shell.css). */
export function breakpointOf(width: number): Breakpoint {
  return width < 700 ? 'phone' : width < 1100 ? 'tablet' : 'desktop';
}

export function useBreakpoint(): Breakpoint {
  const [bp, setBp] = useState<Breakpoint>(() => breakpointOf(window.innerWidth));
  useEffect(() => {
    const on = () => setBp(breakpointOf(window.innerWidth));
    window.addEventListener('resize', on);
    on();
    return () => window.removeEventListener('resize', on);
  }, []);
  return bp;
}

/**
 * The effective scope for a session: a stored or chosen space the user does not hold (another user's space on
 * this device, the admin space, a hand-edited value) falls back to All. All = exactly userSpaceIds(session).
 */
export function resolveScope(scope: Scope, session: ScreenSession | undefined): { scope: Scope; spaceIds: ID[] } {
  const held = session ? userSpaceIds(session) : [];
  if (scope.kind === 'space' && held.includes(scope.spaceId)) return { scope, spaceIds: [scope.spaceId] };
  return { scope: { kind: 'all' }, spaceIds: held };
}

/** Current scope and the space ids it covers (always a subset of userSpaceIds). `session` overrides the store's. */
export function useScope(session?: ScreenSession): { scope: Scope; spaceIds: ID[] } {
  const app = useApp();
  return resolveScope(app.scope, session ?? app.session);
}

/** The current time, refreshed every minute (for the date in the top bar). */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

// ---------- tablet sidebar: icon rail or expanded ----------

const SIDEBAR_KEY = 'ui:sidebar';
let sidebarExpanded = false;
let sidebarLoaded = false;
const sidebarSubs = new Set<(v: boolean) => void>();

function sidebarStorage() {
  const s = getState();
  return s.configured && s.settings.mode === 'trusted' ? deviceCache() : null;
}

function setSidebar(v: boolean): void {
  sidebarExpanded = v;
  for (const f of [...sidebarSubs]) f(v);
}

/** Tablet sidebar state: memory only, also `ui:sidebar` in IdbCache on a trusted device. */
export function useSidebarExpanded(): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(sidebarExpanded);
  useEffect(() => {
    sidebarSubs.add(setV);
    setV(sidebarExpanded);
    if (!sidebarLoaded) {
      sidebarLoaded = true;
      const dc = sidebarStorage();
      if (dc) {
        const before = sidebarExpanded;
        dc.get<unknown>(SIDEBAR_KEY)
          .then((x) => {
            if (typeof x === 'boolean' && sidebarExpanded === before) setSidebar(x);
          })
          .catch(() => undefined);
      }
    }
    return () => {
      sidebarSubs.delete(setV);
    };
  }, []);
  const change = (next: boolean) => {
    setSidebar(next);
    const dc = sidebarStorage();
    if (dc) void dc.set(SIDEBAR_KEY, next).catch(() => undefined);
  };
  return [v, change];
}

export function resetSidebarForTests(): void {
  sidebarExpanded = false;
  sidebarLoaded = false;
}
