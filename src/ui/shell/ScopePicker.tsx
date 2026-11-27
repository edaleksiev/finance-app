import { t } from '../../i18n';
import { spaceName, type ScreenEngine, type ScreenSession } from '../ctx';
import { resolveScope } from '../hooks';
import { go, useRoute } from '../router';
import { setScope, useApp } from '../store';
import { spaceHref, type SpacePage } from './nav';

const SPACE_PAGES: SpacePage[] = ['debts', 'recurring', 'currency', 'categories'];

/**
 * "All" plus every space the user holds (userSpaceIds: never the admin space or another user's space).
 * On a per-space page (`#/s/:id/<page>`) a space opens the same page for that space, and "All" the dashboard.
 */
export function ScopePicker(p: { session: ScreenSession; engine: ScreenEngine }) {
  const app = useApp();
  const { scope } = resolveScope(app.scope, p.session);
  const held = resolveScope({ kind: 'all' }, p.session).spaceIds;
  const route = useRoute();
  const page = route.params.spaceId && (SPACE_PAGES as string[]).includes(route.name) ? (route.name as SpacePage) : null;
  return (
    <label class="scope-picker">
      <span class="scope-label">{t('scope.label')}</span>
      <select
        value={scope.kind === 'space' ? scope.spaceId : 'all'}
        onChange={(e) => {
          const v = e.currentTarget.value;
          const space = v !== 'all' && held.includes(v) ? v : null;
          setScope(space ? { kind: 'space', spaceId: space } : { kind: 'all' });
          if (page) go(space ? spaceHref(space, page).slice(1) : '/dashboard');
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
