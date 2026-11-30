import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { getLang, t } from '../../i18n';
import { LangSwitch } from '../components/bits';
import type { ScreenEngine, ScreenSession } from '../ctx';
import { useNow, type Breakpoint } from '../hooks';
import { Icon } from '../icons';
import { formatClock } from '../format';
import { changeLang, lock, refresh, useApp } from '../store';
import { ScopePicker } from './ScopePicker';
import { SIDEBAR_ID } from './Sidebar';

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

/** Last sync time as text, or "not synced yet". */
export function lastSyncedText(at: number | undefined): string {
  return at === undefined ? t('sync.never') : t('sync.last', { time: formatClock(at) });
}

/** Refresh button plus the polite live region with its outcome ("Updated hh:mm" or the error text). */
function RefreshControl(p: { engine: ScreenEngine }) {
  const app = useApp();
  const busy = !!app.refreshing;
  const m = app.refreshMsg;
  const text = busy ? t('sync.refreshing') : m ? (m.ok ? t('sync.updated', { time: formatClock(m.at) }) : t(m.key)) : '';
  return (
    <div class="tb-refresh">
      <span class={`tb-sync${m && !m.ok && !busy ? ' err' : ''}`} role="status" aria-live="polite">
        {text}
      </span>
      <button type="button" class={`k-icon-btn tb-refresh-btn${busy ? ' spinning' : ''}`} aria-label={t('sync.refresh')} aria-busy={busy} onClick={() => void refresh(p.engine)}>
        <Icon name="refresh" />
      </button>
    </div>
  );
}

function ProfileMenu(p: { name: string }) {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div
      class="profile"
      ref={box}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          box.current?.querySelector<HTMLElement>('.profile-btn')?.focus();
        }
      }}
    >
      <button type="button" class="profile-btn" aria-label={t('nav.profile')} aria-expanded={open} aria-controls="profile-panel" onClick={() => setOpen(!open)}>
        <span class="avatar" aria-hidden="true">
          {initials(p.name)}
        </span>
        <span class="profile-name">{p.name}</span>
      </button>
      {open ? (
        <div id="profile-panel" class="profile-panel" role="group" aria-label={t('nav.profile')}>
          <a class="profile-item" href="#/settings" onClick={() => setOpen(false)}>
            <Icon name="settings" />
            {t('nav.settings')}
          </a>
          <button type="button" class="profile-item" onClick={() => lock()}>
            <Icon name="lock" />
            {t('common.lock')}
          </button>
          <div class="profile-synced">{lastSyncedText(app.lastSyncedAt)}</div>
          <div class="profile-lang">
            <LangSwitch lang={app.settings.lang} onChange={changeLang} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function TopBar(p: {
  title: string;
  actions?: ComponentChildren;
  bp: Breakpoint;
  expanded: boolean;
  onToggle: () => void;
  session: ScreenSession;
  engine: ScreenEngine;
}) {
  const now = useNow();
  const date = new Intl.DateTimeFormat(getLang() === 'tr' ? 'tr-TR' : 'en-GB', p.bp === 'phone' ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  return (
    <header class="topbar">
      {p.bp === 'tablet' ? (
        <button type="button" class="k-icon-btn" aria-label={t('nav.menu')} aria-expanded={p.expanded} aria-controls={SIDEBAR_ID} onClick={p.onToggle}>
          <Icon name="menu" />
        </button>
      ) : null}
      <div class="tb-heading">
        <h1 class="tb-title">{p.title}</h1>
        <div class="tb-date">{date}</div>
      </div>
      {p.actions ? <div class="tb-actions">{p.actions}</div> : null}
      <ScopePicker session={p.session} engine={p.engine} />
      <RefreshControl engine={p.engine} />
      <ProfileMenu name={p.session.displayName ?? ''} />
    </header>
  );
}
