import { t } from '../../i18n';
import { spaceName, type ScreenEngine } from '../ctx';
import { Modal } from '../kit/Modal';
import { Sheet } from '../kit/Sheet';
import { go } from '../router';
import { setScope } from '../store';
import { spaceHref, type NavEntry } from './nav';

/** Asks which space a per-space page should open for (scope "All" with several spaces); the pick becomes the scope. */
export function SpaceChooser(p: { phone: boolean; choice: NavEntry['choose'] | null; engine: ScreenEngine; onClose: () => void }) {
  const Box = p.phone ? Sheet : Modal;
  const c = p.choice;
  return (
    <Box open={!!c} title={t('nav.chooseSpace')} onClose={p.onClose}>
      <ul class="more-list">
        {(c?.spaceIds ?? []).map((id) => (
          <li key={id}>
            <button
              type="button"
              class="more-item"
              onClick={() => {
                p.onClose();
                setScope({ kind: 'space', spaceId: id });
                go(spaceHref(id, c!.page).slice(1));
              }}
            >
              <span class="nav-label">{spaceName(p.engine.state(id), id)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Box>
  );
}
