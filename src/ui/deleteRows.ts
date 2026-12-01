import type { ID } from '../domain/types';
import type { ScreenEngine } from './ctx';

export interface DeletableRow {
  spaceId: ID;
  id: ID;
  kind: 'expense' | 'income' | 'transfer' | 'exchange';
  counterpartSpaceId?: ID;
  transferId?: ID;
}

/** Deletes one row; a transfer also deletes its counterpart leg unless `skipLeg` says it is handled elsewhere. del is idempotent. */
async function deleteOne(engine: ScreenEngine, r: DeletableRow, skipLeg: (spaceId: ID, id: ID) => boolean): Promise<void> {
  const type = r.kind === 'transfer' ? 'transfer' : r.kind === 'exchange' ? 'exchange' : 'tx';
  await engine.record(r.spaceId, { op: 'del', type, key: r.id });
  if (r.kind === 'transfer' && r.counterpartSpaceId && r.transferId) {
    const other = Object.values(engine.state(r.counterpartSpaceId).transfer).find((l) => l.transferId === r.transferId);
    if (other && !skipLeg(r.counterpartSpaceId, other.id)) await engine.record(r.counterpartSpaceId, { op: 'del', type: 'transfer', key: other.id });
  }
}

/**
 * Deletes rows in order and stops at the first failure (`failedAt` = its index; rows from there on are not
 * done, so a retry with `rows.slice(failedAt)` continues). A transfer's counterpart leg is deleted with it,
 * except when that leg is itself in `rows` (it is deleted on its own turn) or is already gone.
 */
export async function deleteRows(
  engine: ScreenEngine,
  rows: DeletableRow[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ deleted: number; failedAt: number | null }> {
  const listed = new Set(rows.map((r) => `${r.spaceId}:${r.id}`));
  let deleted = 0;
  for (let i = 0; i < rows.length; i++) {
    try {
      await deleteOne(engine, rows[i], (s, id) => listed.has(`${s}:${id}`));
    } catch {
      return { deleted, failedAt: i };
    }
    deleted++;
    onProgress?.(deleted, rows.length);
  }
  return { deleted, failedAt: null };
}
