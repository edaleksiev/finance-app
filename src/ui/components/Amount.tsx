import type { Currency, Minor } from '../../core/money';
import { t } from '../../i18n';

/** Big numeric field; the raw text is parsed by the caller with parseAmount. */
export function AmountInput(p: { label: string; value: string; onInput: (v: string) => void; big?: boolean }) {
  return (
    <div class="field">
      <label>
        <span>{p.label}</span>
        <input
          class={p.big ? 'amount-big' : undefined}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={p.value}
          onInput={(e) => p.onInput(e.currentTarget.value)}
        />
      </label>
    </div>
  );
}

export function CurrencySelect(p: { label?: string; value: Currency; options: Currency[]; onChange: (c: Currency) => void }) {
  return (
    <div class="field">
      <label>
        <span>{p.label ?? t('add.currency')}</span>
        <select value={p.value} onChange={(e) => p.onChange(e.currentTarget.value)}>
          {p.options.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/** Minor units as editable text without grouping or symbol, e.g. 2340 -> "23,40". */
export function plainAmount(v: Minor, decimal: ',' | '.'): string {
  return `${Math.floor(v / 100)}${decimal}${String(v % 100).padStart(2, '0')}`;
}

/** Exchange rate to/from with 4 decimals; both amounts are minor units of the same scale. */
export function rateText(from: Minor, to: Minor, decimal: ',' | '.' = '.'): string {
  return (to / from).toFixed(4).replace('.', decimal);
}
