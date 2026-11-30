import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { t } from '../../i18n';
import { useCtx, type ScreenCtx } from '../ctx';
import { useBreakpoint, useScope, useSidebarExpanded } from '../hooks';
import { go, useRoute } from '../router';
import { useApp } from '../store';
import { BottomTabs } from './BottomTabs';
import { MoreSheet } from './MoreSheet';
import { buildNav, type NavEntry } from './nav';
import { PullToRefresh } from './PullToRefresh';
import { Sidebar } from './Sidebar';
import { SpaceChooser } from './SpaceChooser';
import { TopBar } from './TopBar';

type Choice = NonNullable<NavEntry['choose']>;

/** Navigation of the signed-in app around the page content. */
export function useShellNav(p: ScreenCtx) {
  const ctx = useCtx(p);
  const route = useRoute();
  const { spaceIds } = useScope(p.session);
  if (!ctx) return null;
  const admin = !!ctx.session.keyFile.adminSpaceId;
  return { ctx, route, spaceIds, groups: buildNav({ routeName: route.name, admin, scopeIds: spaceIds, engine: ctx.engine }) };
}

export function Shell(p: ScreenCtx & { title: string; actions?: ComponentChildren; children?: ComponentChildren }) {
  const nav = useShellNav(p);
  const bp = useBreakpoint();
  const [railOpen, setRailOpen] = useSidebarExpanded();
  const [more, setMore] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const main = useRef<HTMLElement>(null);
  const app = useApp();
  if (!nav) return <>{p.children}</>;
  const { ctx, route, groups } = nav;

  // the add form lives on the transactions page (Sheet on a phone); its space picker offers the scope's spaces
  const add = () => go('/transactions?add=1');

  return (
    <div class={`shell bp-${bp}`}>
      {/* focus moves to the content without touching the hash (the router owns it) */}
      <a
        class="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
      >
        {t('nav.skip')}
      </a>
      {bp !== 'phone' ? <Sidebar groups={groups} rail={bp === 'tablet' && !railOpen} onChoose={setChoice} /> : null}
      <div class="shell-body">
        <TopBar title={p.title} actions={p.actions} bp={bp} expanded={railOpen} onToggle={() => setRailOpen(!railOpen)} session={ctx.session} engine={ctx.engine} />
        <main class="shell-main" id="main" tabIndex={-1} ref={main}>{p.children}</main>
        {bp !== 'desktop' ? <PullToRefresh target={main} engine={ctx.engine} busy={!!app.refreshing} /> : null}
      </div>
      {bp === 'phone' ? (
        <BottomTabs groups={groups} moreOpen={more} moreCurrent={route.name === 'more'} onAdd={add} onMore={() => setMore(true)} onChoose={setChoice} />
      ) : null}
      <MoreSheet open={more} onClose={() => setMore(false)} groups={groups} onChoose={setChoice} />
      <SpaceChooser phone={bp === 'phone'} choice={choice} engine={ctx.engine} onClose={() => setChoice(null)} />
    </div>
  );
}
