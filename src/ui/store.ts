import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_FORMAT, type NumberFormat } from '../core/money';
import { newId } from '../core/ids';
import type { ID } from '../domain/types';
import { setLang, type Lang, type MsgKey } from '../i18n';
import { IdbCache, makeCache, type LocalCache } from '../storage/cache';
import {
  ephemeralSettings,
  loadDeviceSettings,
  saveDeviceSettings,
  wipeDevice,
  type DeviceMode,
  type DeviceSettings,
  type WipeResult,
} from '../storage/deviceSettings';
import { SyncEngine, type SyncStatus } from '../sync/engine';
import { mergeNewGrants, syncGrants, updateToken, type GrantResult, type Session } from '../vault/vault';
import { SAFE_ID } from '../vault/codes';
import { errorKey } from './errors';
import { clearPin, enablePin } from './pin';
import { getRemoteFactory } from './remoteFactory';
import { RemoteError, type RemoteErrorCode } from '../storage/remote';
import { go } from './router';
import { syncThemeFromDevice } from './theme';
import { registerServiceWorker } from './registerSw';
import { daysUntil, parseExpiry, TOKEN_WARN_DAYS } from './tokenExpiry';

/** Which spaces the shell's views show: all the user holds, or one. Validated against the session on read. */
export type Scope = { kind: 'all' } | { kind: 'space'; spaceId: ID };
const SCOPE_KEY = 'ui:scope';

export interface AppState {
  session?: Session;
  /** view scope; in memory only unless the device is trusted (then also `ui:scope` in IdbCache) */
  scope: Scope;
  engine?: SyncEngine;
  settings: DeviceSettings;
  /** false until the device type was chosen (or loaded from storage) */
  configured: boolean;
  notice?: MsgKey;
  /** admin only: result of the last grant sync (pending / mismatched members) */
  grants?: GrantResult;
  /** admin only: the access token expires within TOKEN_WARN_DAYS (days left, expiry date YYYY-MM-DD) */
  tokenWarning?: { days: number; date: string };
  /** a manual refresh (button or pull-to-refresh) is running */
  refreshing?: boolean;
  /** result of the last manual refresh: when it succeeded, or the error message key */
  refreshMsg?: { ok: true; at: number } | { ok: false; key: MsgKey };
  /** time of the last successful sync (manual or background). In memory only: never persisted. */
  lastSyncedAt?: number;
}

export const AUTO_LOCK_MS = 10 * 60_000;
/** Members look for new grants when the app regains focus, at most this often. */
export const GRANT_CHECK_MS = 10 * 60_000;
export const HIDDEN_LOCK_MS = 60_000;
const ACTIVITY = ['pointerdown', 'keydown', 'touchstart'] as const;

function defaults(): DeviceSettings {
  return { mode: 'trusted', lang: 'en', deviceId: newId(), numberFormat: { ...DEFAULT_FORMAT } };
}

function initial(): AppState {
  const loaded = loadDeviceSettings();
  const settings = loaded ?? defaults();
  setLang(settings.lang);
  return { settings, configured: loaded !== null, scope: { kind: 'all' } };
}

let state: AppState = initial();
let version = 0;
const subs = new Set<() => void>();
let idle: ReturnType<typeof setTimeout> | null = null;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenAt = 0;
let armed = false;
let devCache: IdbCache | null = null;
let lastGrantCheck = 0;
let grantCheckBusy = false;

function set(p: Partial<AppState>): void {
  state = { ...state, ...p };
  version++;
  for (const f of [...subs]) f();
}

export function getState(): AppState {
  return state;
}

/**
 * The device id the vault should write event files under: the stored id on a trusted device (one event file
 * per space and month instead of one per session), undefined in no-trace mode (random per session).
 */
export function vaultDeviceId(): string | undefined {
  const s = state.settings;
  return s.mode === 'trusted' && SAFE_ID.test(s.deviceId) ? s.deviceId : undefined;
}

/** Device-level storage (remembered login code, PIN). null in ephemeral mode: nothing is ever stored. */
export function deviceCache(): LocalCache | null {
  if (state.settings.mode !== 'trusted') return null;
  return (devCache ??= new IdbCache());
}

// ---------- auto-lock ----------

function resetIdle(): void {
  if (idle !== null) clearTimeout(idle);
  idle = setTimeout(lock, AUTO_LOCK_MS);
}
function onVisibility(): void {
  if (state.settings.mode !== 'ephemeral') return;
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    if (hiddenTimer !== null) clearTimeout(hiddenTimer);
    hiddenTimer = setTimeout(lock, HIDDEN_LOCK_MS);
  } else {
    if (hiddenTimer !== null) clearTimeout(hiddenTimer);
    hiddenTimer = null;
    if (hiddenAt && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lock();
    hiddenAt = 0;
  }
}
function onPageHide(): void {
  if (state.settings.mode === 'ephemeral') lock();
}
/** Member: spaces granted while the app is open become visible without locking and unlocking again. */
async function memberGrantCheck(): Promise<void> {
  const s = state.session;
  if (!s || s.role !== 'member' || grantCheckBusy) return;
  if (document.visibilityState === 'hidden' || Date.now() - lastGrantCheck < GRANT_CHECK_MS) return;
  grantCheckBusy = true;
  lastGrantCheck = Date.now();
  try {
    const added = await mergeNewGrants(s);
    if (added.length > 0 && state.session === s) {
      set({}); // re-render: the space lists read the keyring
      void state.engine?.syncOnce(); // pull the new spaces' files
    }
  } catch {
    /* offline: tried again at a later focus */
  } finally {
    grantCheckBusy = false;
  }
}
function onFocusCheck(): void {
  void memberGrantCheck();
}
function arm(): void {
  if (armed) return;
  armed = true;
  for (const ev of ACTIVITY) window.addEventListener(ev, resetIdle, { passive: true, capture: true });
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocusCheck);
  document.addEventListener('visibilitychange', onFocusCheck);
  resetIdle();
}
function disarm(): void {
  if (!armed) return;
  armed = false;
  for (const ev of ACTIVITY) window.removeEventListener(ev, resetIdle, { capture: true });
  window.removeEventListener('pagehide', onPageHide);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('focus', onFocusCheck);
  document.removeEventListener('visibilitychange', onFocusCheck);
  if (idle !== null) clearTimeout(idle);
  if (hiddenTimer !== null) clearTimeout(hiddenTimer);
  idle = hiddenTimer = null;
  hiddenAt = 0;
}

// ---------- scope ----------

function validScope(v: unknown): Scope | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o.kind === 'all') return { kind: 'all' };
  if (o.kind === 'space' && typeof o.spaceId === 'string' && SAFE_ID.test(o.spaceId)) return { kind: 'space', spaceId: o.spaceId };
  return null;
}

/** Scope storage only on a configured trusted device (ephemeral mode: memory only). */
function scopeStorage(): LocalCache | null {
  return state.configured && state.settings.mode === 'trusted' ? deviceCache() : null;
}

/** Sets the view scope at once; persists it on a trusted device. */
export function setScope(scope: Scope): void {
  set({ scope });
  const dc = scopeStorage();
  if (dc) void dc.set(SCOPE_KEY, scope).catch(() => undefined);
}

/** Restores the stored scope (trusted device only). Whether the user holds its space is checked on read (useScope). */
export async function syncScopeFromDevice(): Promise<void> {
  const dc = scopeStorage();
  if (!dc) return;
  const before = state.scope;
  try {
    const v = validScope(await dc.get<unknown>(SCOPE_KEY));
    if (v && state.scope === before) set({ scope: v }); // a choice made during the read wins
  } catch {
    /* storage unavailable: keep current */
  }
}

// ---------- refresh ----------

export type RefreshEngine = { syncOnce?: () => Promise<SyncStatus> };
let inflight: { engine: RefreshEngine; p: Promise<void> } | null = null;
/** Bumped whenever the session changes (lock, unlock): a refresh from an older one must not write its result. */
let epoch = 0;

function statusKey(code: RemoteErrorCode | undefined): MsgKey {
  return errorKey(new RemoteError(code ?? 'other'));
}

/**
 * Manual refresh: one sync round now. Calls while one is running share its promise (syncOnce runs once).
 * Never rejects; the outcome lands in `refreshMsg` (and `lastSyncedAt` on success).
 */
export function refresh(engine: RefreshEngine | undefined = state.engine): Promise<void> {
  if (!engine?.syncOnce) return Promise.resolve();
  if (inflight && inflight.engine === engine) return inflight.p;
  const mine = epoch;
  set({ refreshing: true });
  const run = (async () => {
    let msg: AppState['refreshMsg'];
    let at: number | undefined;
    try {
      const st = await engine.syncOnce!();
      if (st.state === 'idle') {
        at = st.lastSyncAt ?? Date.now();
        msg = { ok: true, at };
      } else {
        msg = { ok: false, key: statusKey(st.error) };
      }
    } catch (e) {
      msg = { ok: false, key: errorKey(e) };
    }
    return { msg, at };
  })();
  const p: Promise<void> = run.then(({ msg, at }) => {
    if (inflight?.p === p) inflight = null;
    if (epoch !== mine) return; // locked or re-unlocked meanwhile: the result belongs to a session that is gone
    set({ refreshing: false, refreshMsg: msg, ...(at !== undefined ? { lastSyncedAt: at } : {}) });
  });
  inflight = { engine, p };
  return p;
}

// ---------- actions ----------

let unsubEngine: (() => void) | undefined;

/** Drops session, engine and (ephemeral) the in-memory cache with it; routes to the lock screen. */
export function lock(): void {
  state.engine?.stop();
  unsubEngine?.();
  unsubEngine = undefined;
  disarm();
  inflight = null;
  epoch++;
  set({ session: undefined, engine: undefined, notice: undefined, grants: undefined, tokenWarning: undefined, scope: { kind: 'all' }, refreshing: false, refreshMsg: undefined, lastSyncedAt: undefined });
  go('/lock');
}

/** Builds and starts the sync engine for an unlocked session. Does not navigate. */
export async function startSession(session: Session, o: { loginCode?: string; pin?: { pin: string; password: string } } = {}): Promise<void> {
  const settings = state.settings;
  void syncThemeFromDevice();
  void syncScopeFromDevice();
  if (o.loginCode && settings.mode === 'trusted') {
    try {
      const dc = deviceCache();
      if (dc) {
        // a PIN seals the password of the login it was set for: a different login code invalidates it
        if ((await dc.get<string>('login')) !== o.loginCode) await clearPin(dc);
        await dc.set('login', o.loginCode);
        if (o.pin) await enablePin(dc, o.pin.pin, o.pin.password);
      }
    } catch {
      /* storage unavailable: the code just is not remembered */
    }
  }
  const dev = vaultDeviceId();
  if (dev) session.deviceId = dev;
  const engine = new SyncEngine({
    remote: session.remote,
    cache: makeCache(settings.mode),
    keyring: session.keyring,
    deviceId: session.deviceId,
    userId: session.userId,
    mode: settings.mode,
  });
  let notice: MsgKey | undefined;
  try {
    await engine.load();
  } catch (e) {
    notice = errorKey(e);
  }
  state.engine?.stop();
  epoch++;
  inflight = null;
  lastGrantCheck = Date.now(); // the unlock just merged grants
  // background syncs count too: keep the time of the last successful one (memory only)
  unsubEngine?.();
  unsubEngine = engine.subscribe(() => {
    const at = engine.status().lastSyncAt;
    if (state.engine !== engine || at === undefined || at === state.lastSyncedAt || engine.status().state !== 'idle') return;
    // a later successful sync replaces a stale manual-refresh outcome (error pill, old "Updated" time)
    set({ lastSyncedAt: at, ...(state.refreshMsg && !state.refreshing ? { refreshMsg: { ok: true as const, at } } : {}) });
  });
  set({ session, engine, notice, lastSyncedAt: undefined, refreshing: false, refreshMsg: undefined });
  arm();
  engine.start();
  if (session.role === 'admin') {
    // the unlock already synced grants: take its result once instead of running the sync again
    const g = session.grants;
    session.grants = undefined;
    if (g) set({ grants: g });
    else void refreshGrants();
    void checkTokenExpiry(session);
  }
}

/** Admin: app-level notice when the access token expires within TOKEN_WARN_DAYS. Never throws. */
async function checkTokenExpiry(session: Session): Promise<void> {
  try {
    const i = await session.remote.info();
    if (state.session !== session || !i.tokenExpiresAt) return;
    const ms = parseExpiry(i.tokenExpiresAt);
    if (Number.isNaN(ms)) return;
    const days = daysUntil(ms);
    set({ tokenWarning: days <= TOKEN_WARN_DAYS ? { days, date: new Date(ms).toISOString().slice(0, 10) } : undefined });
  } catch {
    /* offline or rejected: the sync status reports it */
  }
}

export function dismissTokenWarning(): void {
  set({ tokenWarning: undefined });
}

/** Admin only: writes missing grants and keeps the result for the People screen. Never throws. */
export async function refreshGrants(): Promise<GrantResult | undefined> {
  const session = state.session;
  if (!session || session.role !== 'admin') return undefined;
  try {
    const grants = await syncGrants(session);
    if (state.session === session) set({ grants });
    return grants;
  } catch {
    return state.grants;
  }
}

/**
 * The login code changed (password or token update): a remembered code is replaced and the PIN, which seals
 * the password of the old login, is dropped. Nothing is stored if the code was not remembered.
 */
export async function rememberLoginCode(loginCode: string): Promise<void> {
  try {
    const dc = deviceCache();
    if (!dc || (await dc.get<string>('login')) === undefined) return;
    await clearPin(dc);
    await dc.set('login', loginCode);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Admin: checks the new token against the repository first (reachable and private), then stores it and
 * restarts the engine on a remote built with it. On any failure the old remote and token are kept.
 * Returns the new login code.
 */
export async function replaceToken(token: string): Promise<string> {
  const session = state.session;
  if (!session) throw new Error('locked');
  const { owner, repo } = session.keyFile;
  const next = getRemoteFactory()(owner, repo, token);
  const info = await next.info();
  if (info.isPrivate !== true) throw new RemoteError('public-repo');
  await state.engine?.stopAndWait();
  const old = session.remote;
  session.remote = next; // the key file is written with the new token's remote
  let loginCode: string;
  try {
    loginCode = await updateToken(session, token);
  } catch (e) {
    session.remote = old;
    await startSession(session);
    throw e;
  }
  await rememberLoginCode(loginCode);
  await startSession(session);
  return loginCode;
}

export function changeNumberFormat(numberFormat: NumberFormat): void {
  const settings = { ...state.settings, numberFormat };
  if (state.configured) saveDeviceSettings(settings);
  set({ settings });
}

/**
 * Switches the device mode with a running session: the engine restarts on the matching cache.
 * Going ephemeral first removes everything stored here; a partly failed wipe is reported, the switch still happens.
 */
export async function switchDeviceMode(mode: DeviceMode): Promise<WipeResult> {
  const session = state.session;
  let r: WipeResult = { ok: true, failed: [] };
  await state.engine?.stopAndWait();
  if (mode === 'ephemeral') {
    r = await wipeDevice();
    devCache = null;
    set({ settings: { ...ephemeralSettings(state.settings.lang), numberFormat: state.settings.numberFormat }, configured: true });
  } else {
    set({ settings: { ...state.settings, mode: 'trusted' }, configured: true });
    saveDeviceSettings(state.settings);
    registerServiceWorker();
  }
  if (session) await startSession(session);
  return r;
}

/** Wipes everything stored on this device; on success the app locks. On failure the caller shows the failed steps. */
export async function wipeThisDevice(): Promise<WipeResult> {
  await state.engine?.stopAndWait();
  const r = await forgetDevice();
  if (r.ok) lock();
  return r;
}

export function chooseMode(mode: DeviceMode): void {
  const lang = state.settings.lang;
  if (mode === 'ephemeral') {
    try {
      localStorage.removeItem('app.device'); // an earlier trusted choice must not survive
    } catch {
      /* storage unavailable */
    }
    set({ settings: ephemeralSettings(lang), configured: true });
  } else {
    const settings: DeviceSettings = { ...state.settings, mode: 'trusted' };
    saveDeviceSettings(settings);
    set({ settings, configured: true });
    registerServiceWorker(); // no reload needed after choosing own-device mode
    void syncThemeFromDevice();
  }
}

export function changeLang(lang: Lang): void {
  setLang(lang);
  const settings = { ...state.settings, lang };
  if (state.configured) saveDeviceSettings(settings); // never persist before the device type was chosen
  set({ settings });
}

export function setNotice(notice?: MsgKey): void {
  set({ notice });
}

let onboarding = false;
/** While the setup wizard shows secrets after the session started, the route must not be redirected. */
export function setOnboarding(v: boolean): void {
  onboarding = v;
  version++;
  for (const f of [...subs]) f();
}

export function dismissNotice(): void {
  set({ notice: undefined });
}

/** Clears everything this app stored on the device and returns to the first-visit screen. */
export async function forgetDevice(): Promise<WipeResult> {
  const r = await wipeDevice();
  devCache = null;
  const settings = defaults();
  settings.lang = state.settings.lang;
  set({ settings, configured: false });
  return r;
}

export function resetStoreForTests(): void {
  disarm();
  state.engine?.stop();
  unsubEngine?.();
  unsubEngine = undefined;
  devCache = null;
  state = initial();
  onboarding = false;
  lastGrantCheck = 0;
  grantCheckBusy = false;
  inflight = null;
  epoch++;
  version++;
  for (const f of [...subs]) f();
}

export function useApp() {
  const [, force] = useState(0);
  const seen = version;
  useEffect(() => {
    const f = () => force((n) => n + 1);
    subs.add(f);
    if (version !== seen) f();
    return () => {
      subs.delete(f);
    };
  }, []);
  return { ...state, onboarding, setScope, lock, startSession, chooseMode, changeLang, dismissNotice, dismissTokenWarning, forgetDevice, deviceCache, changeNumberFormat, switchDeviceMode, wipeThisDevice, replaceToken, refreshGrants, rememberLoginCode, refresh };
}
