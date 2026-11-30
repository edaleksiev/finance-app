import { useEffect, useState } from 'preact/hooks';
import type { NumberFormat } from '../core/money';
import type { ID, SpaceState } from '../domain/types';
import type { SyncEngine } from '../sync/engine';
import { t } from '../i18n';
import { useApp } from './store';

/** What the data screens need from the session (a subset, so tests can pass plain objects). */
export interface ScreenSession {
  userId: ID;
  displayName?: string;
  keyring: { spaceIds(): ID[] };
  keyFile: { adminSpaceId?: ID };
}
export type ScreenEngine = Pick<SyncEngine, 'record' | 'state' | 'subscribe'> & Partial<Pick<SyncEngine, 'syncOnce' | 'status'>>;
export interface ScreenCtx {
  engine?: ScreenEngine;
  session?: ScreenSession;
  numberFormat?: NumberFormat;
}

/** Resolves engine/session (props override the app store) and re-renders on engine changes. */
export function useCtx(p: ScreenCtx): { engine: ScreenEngine; session: ScreenSession; numberFormat: NumberFormat } | null {
  const app = useApp();
  const [, force] = useState(0);
  const engine = p.engine ?? app.engine;
  useEffect(() => {
    force((n) => n + 1); // a change between the first render and this subscription must not be missed
    return engine?.subscribe(() => force((n) => n + 1));
  }, [engine]);
  const session = p.session ?? app.session;
  if (!engine || !session) return null;
  return { engine, session, numberFormat: p.numberFormat ?? app.settings.numberFormat };
}

export function spaceName(s: SpaceState, id: ID): string {
  return s.meta?.name ?? id;
}

/** A person's display name; someone no longer listed (removed member, unknown author) is "Others", never a raw id. */
export function personName(name: string | undefined): string {
  return name ?? t('rep.member.others');
}

/** Spaces the user holds keys for, without the admin space. */
export function userSpaceIds(session: ScreenSession): ID[] {
  return session.keyring.spaceIds().filter((id) => id !== session.keyFile.adminSpaceId);
}
