import { Icon } from '../icons';
import type { NavEntry } from './nav';

/** One navigation entry: a link, or a button that asks for the space first. */
export function NavItem(p: { e: NavEntry; class: string; onChoose: (c: NonNullable<NavEntry['choose']>) => void; onNavigate?: () => void; tooltip?: boolean }) {
  const { e } = p;
  const inner = (
    <>
      <Icon name={e.icon} />
      <span class="nav-label">{e.label}</span>
    </>
  );
  const cls = `${p.class}${e.active ? ' active' : ''}`;
  if (e.href)
    return (
      <a class={cls} href={e.href} aria-current={e.active ? 'page' : undefined} title={p.tooltip ? e.label : undefined} onClick={p.onNavigate}>
        {inner}
      </a>
    );
  return (
    <button type="button" class={cls} title={p.tooltip ? e.label : undefined} onClick={() => e.choose && p.onChoose(e.choose)}>
      {inner}
    </button>
  );
}
