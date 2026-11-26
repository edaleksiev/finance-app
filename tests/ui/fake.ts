import { emptyState, reduce } from '../../src/domain/events';
import type { Event, ID, SpaceMeta, SpaceState } from '../../src/domain/types';
import type { ScreenEngine, ScreenSession } from '../../src/ui/ctx';

/** Minimal in-memory engine: record() appends and re-reduces; no crypto, no remote. */
export function fakeEngine(seed: Record<ID, Event[]> = {}) {
  const evs = new Map<ID, Event[]>(Object.entries(seed));
  const subs = new Set<() => void>();
  let n = 0;
  const calls: { spaceId: ID; e: Pick<Event, 'op' | 'type' | 'key' | 'data'> }[] = [];
  const engine: ScreenEngine = {
    async record(spaceId, e) {
      calls.push({ spaceId, e });
      const ev: Event = { id: `ev${++n}`, ts: 1_000_000 + n, device: 'd', user: 'u', ...e };
      evs.set(spaceId, [...(evs.get(spaceId) ?? []), ev]);
      subs.forEach((f) => f());
      return ev;
    },
    state: (id): SpaceState => (evs.has(id) ? reduce(evs.get(id)!) : emptyState()),
    subscribe(f) {
      subs.add(f);
      return () => subs.delete(f);
    },
  };
  return { engine, calls };
}

let k = 0;
export const put = (type: Event['type'], key: ID, data: Record<string, unknown>): Event => ({ id: `s${++k}`, ts: k, device: 'd', user: 'u', op: 'put', type, key, data });
export const metaEv = (m: Omit<SpaceMeta, 'kind'> & { kind?: SpaceMeta['kind'] }): Event => put('meta', m.id, { kind: 'personal', ...m });

export const session = (ids: ID[], userId = 'u1'): ScreenSession => ({ userId, keyring: { spaceIds: () => ids }, keyFile: { adminSpaceId: 'adm' } });
