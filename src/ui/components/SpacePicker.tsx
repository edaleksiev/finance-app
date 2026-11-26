import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { deviceCache, getState } from '../store';

const KEY = 'ui:lastSpace';
let memory: ID | undefined;

/** Last space used for quick add. Persisted only on a trusted device; ephemeral keeps it in memory. */
export async function loadLastSpace(): Promise<ID | undefined> {
  if (getState().settings.mode !== 'trusted') return memory;
  try {
    return (await deviceCache()?.get<ID>(KEY)) ?? memory;
  } catch {
    return memory;
  }
}

export async function saveLastSpace(id: ID): Promise<void> {
  memory = id;
  if (getState().settings.mode !== 'trusted') return;
  try {
    await deviceCache()?.set(KEY, id);
  } catch {
    /* storage unavailable: kept in memory only */
  }
}

export function SpacePicker(p: { label?: string; value: ID; options: { id: ID; name: string }[]; onChange: (id: ID) => void }) {
  return (
    <div class="field">
      <label>
        <span>{p.label ?? t('add.space')}</span>
        <select value={p.value} onChange={(e) => p.onChange(e.currentTarget.value)}>
          {p.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
