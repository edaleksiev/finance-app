import { useMemo, useState } from 'preact/hooks';
import { periodOf, shiftPeriod, todayISO, type Period } from '../../core/period';
import { t } from '../../i18n';
import { Icon } from '../icons';

/** Selected period of a space: shift 0 is the current one. */
export function usePeriod(startDay: number): { per: Period; cur: Period; shift: number; setShift: (n: number) => void; isCurrent: boolean } {
  const [shift, setShift] = useState(0);
  const cur = useMemo(() => periodOf(todayISO(), startDay), [startDay]);
  const per = shift === 0 ? cur : shiftPeriod(cur, shift, startDay);
  return { per, cur, shift, setShift, isCurrent: shift === 0 };
}

export function PeriodPicker(p: { period: Period; shift: number; onShift: (n: number) => void }) {
  return (
    <div class="txp-nav period-picker">
      <button type="button" class="k-icon-btn" aria-label={t('tx.prev')} onClick={() => p.onShift(p.shift - 1)}>
        <Icon name="chevronLeft" />
      </button>
      <strong class="txp-nav-label">
        {p.period.start} – {p.period.end}
      </strong>
      <button type="button" class="k-icon-btn" aria-label={t('tx.next')} onClick={() => p.onShift(p.shift + 1)}>
        <Icon name="chevronRight" />
      </button>
    </div>
  );
}
