import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { Icon } from '../icons';
import { t } from '../../i18n';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

let locks = 0;
let savedOverflow = '';
function lockScroll(): void {
  if (locks++ === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
}
function unlockScroll(): void {
  if (--locks === 0) document.body.style.overflow = savedOverflow;
}

/** Shared behaviour of Modal and Sheet: focus in/out, Esc, Tab trap, backdrop click, body scroll lock. */
export function Overlay(p: { open: boolean; title: string; onClose: () => void; kind: 'modal' | 'sheet'; class?: string; children?: ComponentChildren }) {
  const panel = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const onClose = useRef(p.onClose);
  onClose.current = p.onClose;

  useEffect(() => {
    if (!p.open) return;
    const prev = document.activeElement as HTMLElement | null;
    lockScroll();
    const el = panel.current;
    const target =
      el?.querySelector<HTMLElement>('[data-autofocus]') ??
      el?.querySelector<HTMLElement>('.k-overlay-body ' + FOCUSABLE.split(',').join(',.k-overlay-body ')) ??
      el?.querySelector<HTMLElement>(FOCUSABLE);
    (target ?? el)?.focus();
    return () => {
      unlockScroll();
      prev?.focus?.();
    };
  }, [p.open]);

  if (!p.open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose.current();
      return;
    }
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const a = items[0];
    const z = items[items.length - 1];
    const cur = document.activeElement;
    if (e.shiftKey && (cur === a || cur === panel.current)) {
      e.preventDefault();
      z.focus();
    } else if (!e.shiftKey && cur === z) {
      e.preventDefault();
      a.focus();
    }
  };

  return (
    <div class={`k-backdrop k-backdrop-${p.kind}`} onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnBackdrop.current) onClose.current();
        downOnBackdrop.current = false;
      }} onKeyDown={onKeyDown}>
      <div ref={panel} class={`k-${p.kind}${p.class ? ' ' + p.class : ''}`} role="dialog" aria-modal="true" aria-label={p.title} tabIndex={-1}>
        <header class="k-overlay-head">
          <h2>{p.title}</h2>
          <button type="button" class="k-icon-btn" aria-label={t('common.close')} onClick={() => onClose.current()}>
            <Icon name="close" />
          </button>
        </header>
        <div class="k-overlay-body">{p.children}</div>
      </div>
    </div>
  );
}
