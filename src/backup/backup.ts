import { emptyState } from '../domain/events';
import type { EntityType, ID, SpaceState } from '../domain/types';
import type { RemoteStore } from '../storage/remote';
import type { SyncEngine } from '../sync/engine';

/** What the backup functions need from a Session (a subset, so tests can pass plain objects). */
export interface BackupSession {
  userId: ID;
  keyring: { spaceIds(): ID[] };
  keyFile: { adminSpaceId?: ID };
  remote: RemoteStore;
}
type BackupEngine = Pick<SyncEngine, 'state'>;
type RecordEngine = Pick<SyncEngine, 'state' | 'record'>;

export const ENCRYPTED_FORMAT = 'finance-encrypted-backup';
const JSON_TYPE = 'application/json';
/** Tables restored by importReadable; users, invites and the space meta are never imported. */
const IMPORT_ORDER: EntityType[] = ['category', 'debt', 'recurring', 'tx', 'transfer', 'exchange'];
const EMPTY_REQUIRED: EntityType[] = ['tx', 'transfer', 'exchange', 'debt', 'recurring'];
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Spaces the user holds keys for (the admin space is internal and never exported). */
function heldSpaces(s: BackupSession): ID[] {
  return s.keyring.spaceIds().filter((id) => id !== s.keyFile.adminSpaceId);
}

/** Readable JSON backup: `{ exportedAt, spaces: { [id]: SpaceState } }` for every space the user holds. */
export async function exportReadable(s: BackupSession, engine: BackupEngine): Promise<Blob> {
  const spaces: Record<ID, SpaceState> = {};
  for (const id of heldSpaces(s)) spaces[id] = engine.state(id);
  return new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), spaces }, null, 2)], { type: JSON_TYPE });
}

/**
 * Encrypted backup: meta.json, the user's own key files and all event files of held spaces, exactly as
 * stored on the remote (still encrypted).
 */
export async function exportEncrypted(s: BackupSession): Promise<Blob> {
  const held = new Set(heldSpaces(s));
  if (s.keyFile.adminSpaceId && s.keyring.spaceIds().includes(s.keyFile.adminSpaceId)) held.add(s.keyFile.adminSpaceId);
  const own = new Set(['meta.json', `keys/${s.userId}.enc`, `keys/${s.userId}.recovery.enc`]);
  const wanted = (await s.remote.list()).map((f) => f.path).filter((p) => {
    if (own.has(p)) return true;
    const m = /^spaces\/([^/]+)\/events\//.exec(p);
    return !!m && held.has(m[1]);
  });
  const files: Record<string, string> = {};
  for (const path of wanted) {
    const f = await s.remote.read(path);
    if (f) files[path] = f.text;
  }
  return new Blob([JSON.stringify({ format: ENCRYPTED_FORMAT, version: 1, files })], { type: JSON_TYPE });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Restore path: re-records the entities of a readable backup into an EMPTY space as `put` events with new
 * event ids but the same entity keys. `sourceSpaceId` picks the space inside the file (optional when the
 * file holds one space or one with the target's id). Returns the number of entities restored.
 */
export async function importReadable(blob: Blob, engine: RecordEngine, targetSpaceId: ID, sourceSpaceId?: ID): Promise<number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await blob.text());
  } catch {
    throw new Error('invalid-backup');
  }
  if (!isObj(parsed) || !isObj(parsed.spaces)) throw new Error('invalid-backup');
  const spaces = parsed.spaces;
  const ids = Object.keys(spaces);
  const srcId = sourceSpaceId ?? (ids.length === 1 ? ids[0] : ids.includes(targetSpaceId) ? targetSpaceId : undefined);
  const src = srcId !== undefined && Object.prototype.hasOwnProperty.call(spaces, srcId) ? spaces[srcId] : undefined;
  if (!isObj(src)) throw new Error('invalid-backup');

  // validate everything before the first write
  const planned: { type: EntityType; key: ID; data: Record<string, unknown> }[] = [];
  for (const type of IMPORT_ORDER) {
    const table = src[type] ?? {};
    if (!isObj(table)) throw new Error('invalid-backup');
    for (const [key, rec] of Object.entries(table)) {
      if (key === '' || BAD_KEYS.has(key) || !isObj(rec)) throw new Error('invalid-backup');
      const { id: _id, ...data } = rec;
      planned.push({ type, key, data });
    }
  }
  const cur = engine.state(targetSpaceId) ?? emptyState();
  if (EMPTY_REQUIRED.some((t) => Object.keys(cur[t as 'tx']).length > 0)) throw new Error('space-not-empty');

  for (const p of planned) await engine.record(targetSpaceId, { op: 'put', type: p.type, key: p.key, data: p.data });
  return planned.length;
}
