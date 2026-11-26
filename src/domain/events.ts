import type { Event, EntityType, SpaceState } from './types';

export function emptyState(): SpaceState {
  return { category: {}, tx: {}, transfer: {}, exchange: {}, debt: {}, recurring: {}, user: {}, invite: {} };
}

type Bag = Record<string, unknown>;

const TYPES: ReadonlySet<string> = new Set(['meta', 'category', 'tx', 'transfer', 'exchange', 'debt', 'recurring', 'user', 'invite']);
const OPS: ReadonlySet<string> = new Set(['put', 'patch', 'del']);
const BAD_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function valid(e: Event): boolean {
  return (
    typeof e.id === 'string' &&
    typeof e.type === 'string' && TYPES.has(e.type) &&
    typeof e.op === 'string' && OPS.has(e.op) &&
    typeof e.key === 'string' && e.key !== '' && !BAD_KEYS.has(e.key) &&
    typeof e.ts === 'number' && Number.isFinite(e.ts)
  );
}

function cmp(a: Event, b: Event): number {
  if (a.ts !== b.ts) return a.ts - b.ts;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Pure replay: sort by (ts, id), dedupe by event id, apply put/patch/del.
 * del tombstones (type,key): later put/patch for it are ignored.
 */
export function reduce(events: Event[]): SpaceState {
  const state = emptyState();
  const seen = new Set<string>();
  const dead = new Set<string>();
  for (const e of events.filter(valid).sort(cmp)) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const tomb = e.type + '\u0000' + e.key;
    if (dead.has(tomb)) continue;
    const isMeta = e.type === 'meta';
    const table = isMeta ? undefined : ((state as unknown as Record<EntityType, Record<string, Bag>>)[e.type]);
    if (!isMeta && !table) continue; // unknown type
    const cur: Bag | undefined = isMeta ? (state.meta as unknown as Bag | undefined) : table![e.key];
    let next: Bag | undefined;
    if (e.op === 'del') {
      dead.add(tomb);
      if (isMeta) state.meta = undefined;
      else delete table![e.key];
      continue;
    } else if (e.op === 'put') {
      next = { id: e.key, ...structuredClone(e.data ?? {}) };
    } else {
      next = { ...(cur ?? { id: e.key }), ...structuredClone(e.data ?? {}) };
    }
    if (isMeta) state.meta = next as unknown as SpaceState['meta'];
    else table![e.key] = next;
  }
  if (state.meta === undefined) delete state.meta;
  return state;
}
