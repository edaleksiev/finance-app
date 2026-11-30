import type { ComponentChildren } from 'preact';

export type IconName =
  | 'dashboard' | 'transactions' | 'calendar' | 'reports' | 'loans' | 'recurring' | 'currency' | 'people'
  | 'categories' | 'settings' | 'plus' | 'more' | 'lock' | 'chevronLeft' | 'chevronRight' | 'income' | 'expense'
  | 'transfer' | 'exchange' | 'search' | 'filter' | 'close' | 'menu' | 'print' | 'download' | 'wallet' | 'info' | 'refresh';

const G: Record<IconName, ComponentChildren> = {
  dashboard: (<><rect x="4" y="4" width="7" height="8" rx="1.5" /><rect x="13" y="4" width="7" height="5" rx="1.5" /><rect x="4" y="14" width="7" height="6" rx="1.5" /><rect x="13" y="11" width="7" height="9" rx="1.5" /></>),
  transactions: (<><path d="M5 8h14" /><path d="M15 4l4 4-4 4" /><path d="M19 16H5" /><path d="M9 12l-4 4 4 4" /></>),
  calendar: (<><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M8 3v4M16 3v4" /></>),
  reports: (<><path d="M5 20V4" /><path d="M5 20h15" /><path d="M9 16v-4M13 16V8M17 16v-6" /></>),
  loans: (<><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6.5 9.5v5M17.5 9.5v5" /></>),
  recurring: (<><path d="M19 12a7 7 0 0 0-12-4.9L5 9" /><path d="M5 4v5h5" /><path d="M5 12a7 7 0 0 0 12 4.9L19 15" /><path d="M19 20v-5h-5" /></>),
  currency: (<><circle cx="12" cy="12" r="8.5" /><path d="M14.5 9.5c-.5-1-1.4-1.5-2.5-1.5-1.4 0-2.5.8-2.5 2s1 1.7 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2c-1.1 0-2-.5-2.5-1.5M12 6.5V8M12 16v1.5" /></>),
  people: (<><circle cx="9" cy="8.5" r="3" /><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5" /><circle cx="17" cy="9.5" r="2.2" /><path d="M16.5 14.2c2.4.2 4 1.9 4 4.3" /></>),
  categories: (<><path d="M4 4h7v7H4z" /><circle cx="16.5" cy="7.5" r="3.5" /><path d="M7.5 13l3.5 7H4z" /><path d="M14 14h6v6h-6z" /></>),
  settings: (<><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>),
  plus: (<path d="M12 5v14M5 12h14" />),
  more: (<><circle cx="5.5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="18.5" cy="12" r="1" /></>),
  refresh: (<><path d="M19.5 12a7.5 7.5 0 0 1-13 5.1" /><path d="M4.5 12a7.5 7.5 0 0 1 13-5.1" /><path d="M18 3.5v4h-4" /><path d="M6 20.5v-4h4" /></>),
  lock: (<><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /><path d="M12 14.5v2" /></>),
  chevronLeft: (<path d="M14.5 6l-6 6 6 6" />),
  chevronRight: (<path d="M9.5 6l6 6-6 6" />),
  income: (<><path d="M12 19V6" /><path d="M6.5 11.5L12 6l5.5 5.5" /><path d="M5 20h14" /></>),
  expense: (<><path d="M12 5v13" /><path d="M6.5 12.5L12 18l5.5-5.5" /><path d="M5 4h14" /></>),
  transfer: (<><path d="M4 9h13" /><path d="M13.5 5.5L17 9l-3.5 3.5" /><path d="M20 15H7" /><path d="M10.5 11.5L7 15l3.5 3.5" /></>),
  exchange: (<><circle cx="8" cy="8" r="4" /><circle cx="16" cy="16" r="4" /><path d="M16 4.5h3.5V8M8 19.5H4.5V16" /></>),
  search: (<><circle cx="11" cy="11" r="6" /><path d="M15.5 15.5L20 20" /></>),
  filter: (<><path d="M4 6h16" /><path d="M7 12h10" /><path d="M10 18h4" /></>),
  close: (<path d="M6 6l12 12M18 6L6 18" />),
  menu: (<path d="M4 7h16M4 12h16M4 17h16" />),
  print: (<><path d="M7 9V4h10v5" /><rect x="4" y="9" width="16" height="8" rx="2" /><path d="M7 14h10v6H7z" /></>),
  wallet: (<><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3" /><rect x="4" y="8" width="16" height="11" rx="2.5" /><path d="M15.5 13.5h2" /></>),
  info: (<><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5" /><path d="M12 7.6v.4" /></>),
  download: (<><path d="M12 4v11" /><path d="M7 10.5l5 5 5-5" /><path d="M5 20h14" /></>),
};

export const ICON_NAMES = Object.keys(G) as IconName[];

export function Icon({ name, size = 20, title }: { name: IconName; size?: number; title?: string }) {
  return (
    <svg
      class="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      {...(title ? { role: 'img' } : { 'aria-hidden': 'true' })}
    >
      {title ? <title>{title}</title> : null}
      {G[name]}
    </svg>
  );
}
