import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { Icon } from '../icons';
import { t } from '../../i18n';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Shared behaviour of Modal and Sheet: focus in/out, Esc, Tab trap, backdrop click, body scroll lock. */
export function Overlay(p: { open: boolean; title: string; onClose: () => void; kind: 'modal' | 'sheet'; children?: ComponentChildren }) {
  const panel = useRef<HTMLDivElement>(null);
  const onClose = useRef(p.onClose);
  onClose.current = p.onClose;

  useEffect(() => {
    if (!p.open) return;
    const prev = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const el = panel.current;
    const first = el?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el)?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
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
    <div class={`k-backdrop ${p.kind}`} onClick={(e) => e.target === e.currentTarget && onClose.current()} onKeyDown={onKeyDown}>
      <div ref={panel} class={`k-${p.kind}`} role="dialog" aria-modal="true" aria-label={p.title} tabIndex={-1}>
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
