import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../i18n';
import { Icon } from '../icons';
import { refresh } from '../store';
import type { RefreshEngine } from '../store';

/** Drag distance (px) that arms a refresh. */
export const PULL_THRESHOLD = 70;
const MAX_PULL = 110;

const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"]';

function overlayOpen(): boolean {
  return document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

/** True if the touch started inside something scrolled down (an inner scroller), so the pull is a normal scroll. */
function innerScrolled(from: EventTarget | null, stop: Element): boolean {
  for (let n = from as Element | null; n && n !== stop && n.nodeType === 1; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY;
    if ((o === 'auto' || o === 'scroll') && n.scrollTop > 0) return true;
  }
  return false;
}

/**
 * Touch pull-to-refresh for the page content. Touch events only (a mouse never triggers), passive listeners that
 * never call preventDefault, so normal scrolling and iOS rubber-banding are untouched. Active only while the page
 * is at the top and no dialog is open; a mostly horizontal drag is ignored.
 */
export function PullToRefresh(p: { target: RefObject<HTMLElement | null>; engine?: RefreshEngine; busy: boolean }) {
  const [pull, setPull] = useState(0);
  const busyRef = useRef(p.busy);
  busyRef.current = p.busy;
  const engine = useRef(p.engine);
  engine.current = p.engine;

  useEffect(() => {
    const el = p.target.current;
    if (!el) return;
    let y0 = 0;
    let x0 = 0;
    let dy = 0;
    let live = false;
    const reset = () => {
      live = false;
      dy = 0;
      setPull(0);
    };
    const start = (e: TouchEvent) => {
      reset();
      if (e.touches.length !== 1 || busyRef.current || overlayOpen()) return;
      const top = (document.scrollingElement?.scrollTop ?? window.scrollY) <= 0 && window.scrollY <= 0;
      if (!top || innerScrolled(e.target, el) || (e.target as Element | null)?.closest?.(FIELD)) return;
      y0 = e.touches[0].clientY;
      x0 = e.touches[0].clientX;
      live = true;
    };
    const move = (e: TouchEvent) => {
      if (!live) return;
      if (e.touches.length !== 1 || overlayOpen()) return reset();
      const x = e.touches[0].clientX - x0;
      const y = e.touches[0].clientY - y0;
      if (y <= 0 || Math.abs(x) > y) {
        dy = 0;
        setPull(0);
        if (Math.abs(x) > Math.abs(y) && Math.abs(x) > 10) live = false; // horizontal gesture: not ours
        return;
      }
      dy = y;
      setPull(Math.min(y, MAX_PULL));
    };
    const end = () => {
      const fire = live && dy > PULL_THRESHOLD && !overlayOpen();
      reset();
      if (fire) void refresh(engine.current);
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end, { passive: true });
    el.addEventListener('touchcancel', reset, { passive: true });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', reset);
    };
  }, [p.target]);

  const show = pull > 8 || p.busy;
  if (!show) return null;
  const armed = pull > PULL_THRESHOLD;
  return (
    <div class={`ptr${armed ? ' armed' : ''}${p.busy ? ' busy' : ''}`} style={{ '--pull': `${p.busy ? 56 : Math.min(pull, MAX_PULL)}px` }} aria-hidden="true">
      <span class="ptr-chip">
        <Icon name="refresh" size={18} />
        <span>{p.busy ? t('sync.refreshing') : armed ? t('sync.release') : t('sync.pull')}</span>
      </span>
    </div>
  );
}
