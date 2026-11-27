import { t } from '../../i18n';
import { spaceName, type ScreenEngine, type ScreenSession } from '../ctx';
import { resolveScope } from '../hooks';
import { setScope, useApp } from '../store';

/** "All" plus every space the user holds (userSpaceIds: never the admin space or another user's space). */
export function ScopePicker(p: { session: ScreenSession; engine: ScreenEngine }) {
  const app = useApp();
  const { scope } = resolveScope(app.scope, p.session);
  const held = resolveScope({ kind: 'all' }, p.session).spaceIds;
  return (
    <label class="scope-picker">
      <span class="scope-label">{t('scope.label')}</span>
      <select
        value={scope.kind === 'space' ? scope.spaceId : 'all'}
        onChange={(e) => {
          const v = e.currentTarget.value;
          setScope(v !== 'all' && held.includes(v) ? { kind: 'space', spaceId: v } : { kind: 'all' });
        }}
      >
        <option value="all">{t('scope.all')}</option>
        {held.map((id) => (
          <option key={id} value={id}>
            {spaceName(p.engine.state(id), id)}
          </option>
        ))}
      </select>
    </label>
  );
}
