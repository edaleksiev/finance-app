import type { Currency, Minor } from '../core/money';

export type ID = string;

export interface SpaceMeta { id: ID; name: string; kind: 'personal' | 'shared' | 'admin'; currencies: Currency[]; baseCurrency: Currency; periodStartDay: number; members: { userId: ID; displayName: string }[] }
export interface Category { id: ID; name: string; icon: string; color: string; archived?: boolean }
export interface Tx { id: ID; kind: 'expense' | 'income'; date: string; amount: Minor; currency: Currency; categoryId?: ID; note?: string; enteredBy: ID; debtId?: ID; recurringId?: ID; recurringPeriod?: string; imported?: boolean }
export interface TransferLeg { id: ID; transferId: ID; direction: 'out' | 'in'; counterpartSpaceId: ID; date: string; amount: Minor; currency: Currency; note?: string; enteredBy: ID }
export interface Exchange { id: ID; date: string; fromAmount: Minor; fromCurrency: Currency; toAmount: Minor; toCurrency: Currency; note?: string; enteredBy: ID }
export interface Debt { id: ID; name: string; currency: Currency; total: Minor; installment: Minor; count: number; firstDue: string; dueDay: number; note?: string; closed?: boolean }
export interface Recurring { id: ID; name: string; kind: 'expense' | 'income'; amount: Minor; currency: Currency; categoryId?: ID; dayOfMonth: number; fromPeriod: string; toPeriod?: string; debtId?: ID }
/** admin space only */
export interface UserRec {
  id: ID; displayName: string; role: 'admin' | 'member'; spaceIds: ID[];
  /** b64url SHA-256 of the canonical public key the admin verified; null/absent = not pinned (e.g. after a reset invite) */
  pubPin?: string | null;
  /** spaces whose key reached the user's current key pair (invite payload or grant file) */
  grantedSpaceIds?: ID[];
}
/** admin space only */
export interface InviteRec {
  id: ID; userId: ID; createdAt: string; expiresAt: string; acceptedAt?: string;
  /** b64url 32-byte HMAC key; the accepted user's meta.json entry carries a MAC of its public key under it */
  macKey?: string;
}

export type EntityType = 'meta' | 'category' | 'tx' | 'transfer' | 'exchange' | 'debt' | 'recurring' | 'user' | 'invite';

export interface Event { id: ID; ts: number; device: ID; user: ID; op: 'put' | 'patch' | 'del'; type: EntityType; key: ID; data?: Record<string, unknown> }

export interface SpaceState {
  meta?: SpaceMeta;
  category: Record<ID, Category>;
  tx: Record<ID, Tx>;
  transfer: Record<ID, TransferLeg>;
  exchange: Record<ID, Exchange>;
  debt: Record<ID, Debt>;
  recurring: Record<ID, Recurring>;
  user: Record<ID, UserRec>;
  invite: Record<ID, InviteRec>;
}
