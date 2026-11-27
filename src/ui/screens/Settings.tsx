import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatAmount, type NumberFormat } from '../../core/money';
import { periodOf, shiftPeriod, todayISO, type Period } from '../../core/period';
import { exportEncrypted, exportReadable } from '../../backup/backup';
import { exportExcel } from '../../export/excel';
import type { ID, SpaceState } from '../../domain/types';
import { t, type MsgKey } from '../../i18n';
import { DecryptError } from '../../crypto/aead';
import { changePassword, unlock } from '../../vault/vault';
import { backupName, downloadBlob } from '../download';
import { BackupReminder, markBackupDone } from '../components/BackupReminder';
import { CopyBox, ErrorLine, Field, LangSwitch } from '../components/bits';
import { checkPasswords } from '../components/bits';
import { useTask } from '../components/forms';
import { getRemoteFactory } from '../remoteFactory';
import { clearPin, enablePin, hasPin, validPin } from '../pin';
import { go } from '../router';
import { useApp, vaultDeviceId } from '../store';
import { userSpaceIds } from '../ctx';
import { daysUntil, parseExpiry, TOKEN_WARN_DAYS } from '../tokenExpiry';
import { getTheme, setTheme, type Theme } from '../theme';
import { Icon } from '../icons';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Segmented } from '../kit/Segmented';


/** Periods from the first dated item to the current period (at least the current one). */
function periodsFor(state: SpaceState, today: string): Period[] {
  const sd = state.meta?.periodStartDay ?? 1;
  const cur = periodOf(today, sd);
  const dates = [...Object.values(state.tx), ...Object.values(state.transfer), ...Object.values(state.exchange)].map((x) => x.date).sort();
  let p = dates.length > 0 && dates[0] < cur.start ? periodOf(dates[0], sd) : cur;
  const out: Period[] = [];
  for (let i = 0; i < 600 && p.key <= cur.key; i++) {
    out.push(p);
    p = shiftPeriod(p, 1, sd);
  }
  return out.length > 0 ? out : [cur];
}

const DECIMALS: NumberFormat['decimal'][] = [',', '.'];
const GROUPS: NumberFormat['group'][] = ['.', ',', ' ', ''];

export function Settings() {
  const app = useApp();
  const { session, engine } = app;
  const mode = app.settings.mode;
  const trusted = mode === 'trusted';
  const admin = session?.role === 'admin';

  const [expiry, setExpiry] = useState<number | null>(null);
  const [pinOn, setPinOn] = useState(false);
  const [hasLogin, setHasLogin] = useState(false);
  const [unsynced, setUnsynced] = useState<{ n: number; run: () => Promise<void> } | null>(null);
  const [pinForm, setPinForm] = useState(false);
  const [pin, setPin] = useState('');
  const [pinPw, setPinPw] = useState('');
  const [pinMsg, setPinMsg] = useState<MsgKey | ''>('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [newCode, setNewCode] = useState('');
  const [tokenCode, setTokenCode] = useState('');
  const [token, setToken] = useState('');
  const [shownCode, setShownCode] = useState<string | null>(null);
  const [codeMsg, setCodeMsg] = useState<MsgKey | ''>('');
  const [confirm, setConfirm] = useState<'ephemeral' | 'wipe' | ''>('');
  const [wipeFailed, setWipeFailed] = useState<string[] | null>(null);
  const [modeFailed, setModeFailed] = useState<string[] | null>(null);
  const [spaceId, setSpaceId] = useState<ID>('');
  const [done, setDone] = useState<'' | 'readable' | 'encrypted' | 'excel'>('');
  const [theme, setThemeState] = useState<Theme>(getTheme);

  const pwTask = useTask();
  const tokenTask = useTask();
  const pinTask = useTask();
  const backupTask = useTask();
  const [confirmDownload, setConfirmDownload] = useState<'readable' | 'excel' | null>(null);
  const modeTask = useTask();
  const wipeTask = useTask();

  useEffect(() => {
    if (!session) return;
    let live = true;
    session.remote
      .info()
      .then((i) => {
        if (live && i.tokenExpiresAt) {
          const ms = parseExpiry(i.tokenExpiresAt);
          if (!Number.isNaN(ms)) setExpiry(ms);
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [session]);

  useEffect(() => {
    const dc = trusted ? app.deviceCache() : null;
    if (!dc) {
      setHasLogin(false);
      return setPinOn(false);
    }
    hasPin(dc).then(setPinOn, () => setPinOn(false));
    dc.get<string>('login').then((c) => setHasLogin(!!c), () => setHasLogin(false));
  }, [trusted, session]);

  if (!session || !engine) return null;

  // a failed wipe leaves nothing else to do here: report it and let the user lock
  if (wipeFailed) {
    return (
      <div class="dash mg mg-settings">
        <Card title={t('settings.wipe')} class="mg-narrow">
          <p class="error" role="alert">{t('settings.wipeFailed', { steps: wipeFailed.join(', ') })}</p>
          <div class="mg-actions">
            <Button onClick={() => app.lock()}>{t('settings.wipeLockNow')}</Button>
          </div>
        </Card>
      </div>
    );
  }

  const nf = app.settings.numberFormat;
  const spaces = userSpaceIds(session);
  const selected = spaceId && spaces.includes(spaceId) ? spaceId : spaces[0] ?? '';
  const days = expiry === null ? null : daysUntil(expiry);

  const setFormat = (next: Partial<NumberFormat>) => {
    const f = { ...nf, ...next };
    if (f.group === f.decimal) {
      if (next.decimal !== undefined) f.group = f.decimal === ',' ? '.' : ',';
      else f.decimal = f.group === ',' ? '.' : ',';
    }
    app.changeNumberFormat(f);
  };

  async function changePw() {
    const bad = checkPasswords(pw, pw2);
    if (bad) return pwTask.setErr(bad);
    const r = await pwTask.run(async () => {
      const code = await changePassword(session!, pw);
      await app.rememberLoginCode(code);
      return code;
    }, 'password');
    if (r.ok) {
      setNewCode(r.value);
      setPw('');
      setPw2('');
      setPinOn(false);
    }
  }

  async function showCode() {
    if (shownCode !== null || codeMsg) {
      setShownCode(null);
      setCodeMsg('');
      return;
    }
    if (!trusted) return setCodeMsg('settings.codeEphemeral');
    let stored: string | undefined;
    try {
      stored = await app.deviceCache()?.get<string>('login');
    } catch {
      stored = undefined;
    }
    if (stored) setShownCode(stored);
    else setCodeMsg('settings.codeNone');
  }

  async function turnPinOn() {
    if (!validPin(pin)) return setPinMsg('lock.pinInvalid');
    setPinMsg('');
    const dc = app.deviceCache();
    if (!dc) return;
    const r = await pinTask.run(async () => {
      const stored = await dc.get<string>('login');
      if (!stored) {
        setPinMsg('settings.pinNeedsCode');
        return false;
      }
      try {
        await unlock(stored, pinPw, getRemoteFactory(), { deviceId: vaultDeviceId() }); // proves the password
      } catch (e) {
        if (e instanceof DecryptError) {
          setPinMsg('settings.pinWrongPassword');
          return false;
        }
        throw e;
      }
      await enablePin(dc, pin, pinPw);
      return true;
    });
    if (r.ok && r.value) {
      setPinOn(true);
      setPinForm(false);
    }
    setPin('');
    setPinPw('');
  }

  async function turnPinOff() {
    const dc = app.deviceCache();
    if (!dc) return;
    const r = await pinTask.run(() => clearPin(dc));
    if (r.ok) setPinOn(false);
  }

  /** Pushes pending changes first; unsynced changes need an explicit "discard" before `run` goes on. */
  async function guarded(run: () => Promise<void>) {
    setUnsynced(null);
    const st = await engine!.syncOnce();
    if (st.pending > 0) return setUnsynced({ n: st.pending, run });
    await run();
  }

  async function updateTokenNow() {
    if (!token.trim()) return tokenTask.setErr('err.required');
    await guarded(async () => {
      const r = await tokenTask.run(() => app.replaceToken(token.trim()));
      if (r.ok) {
        setTokenCode(r.value);
        setToken('');
        setPinOn(false);
      }
    });
  }

  /** No-trace mode: a readable file (JSON or Excel) stays on this computer, so it needs a second tap. */
  function askBackup(kind: 'readable' | 'encrypted' | 'excel') {
    if (!trusted && kind !== 'encrypted') {
      setDone('');
      setConfirmDownload(kind);
      return;
    }
    void backup(kind);
  }

  async function backup(kind: 'readable' | 'encrypted' | 'excel') {
    setConfirmDownload(null);
    setDone('');
    const r = await backupTask.run(async () => {
      let blob: Blob;
      if (kind === 'readable') blob = await exportReadable(session!, engine!);
      else if (kind === 'encrypted') blob = await exportEncrypted(session!);
      else {
        const state = engine!.state(selected);
        blob = await exportExcel(state, periodsFor(state, todayISO()), app.settings.lang);
      }
      downloadBlob(blob, backupName(kind));
      if (kind !== 'excel') await markBackupDone();
    });
    if (r.ok) setDone(kind);
  }

  async function switchMode(to: 'trusted' | 'ephemeral') {
    setModeFailed(null);
    await guarded(async () => {
      const r = await modeTask.run(() => app.switchDeviceMode(to));
      setConfirm('');
      if (r.ok && !r.value.ok) setModeFailed(r.value.failed);
    });
  }

  async function wipe() {
    await guarded(async () => {
      const r = await wipeTask.run(() => app.wipeThisDevice());
      setConfirm('');
      if (r.ok && !r.value.ok) setWipeFailed(r.value.failed);
    });
  }

  const chooseTheme = (v: Theme) => {
    setThemeState(v);
    void setTheme(v);
  };
  const confirmBox = (label: string, text: string, yes: ComponentChildren, onCancel: () => void, extra?: ComponentChildren) => (
    <div class="mg-confirm-box" role="alertdialog" aria-label={label}>
      <p>{text}</p>
      {extra}
      <div class="mg-actions">
        {yes}
        <Button variant="outline" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </div>
  );

  return (
    <div class="dash mg mg-settings">
      <div class="dash-head">
        <div>
          <h2 class="dash-title">{t('settings.title')}</h2>
          <p class="dash-period">{trusted ? t('settings.subTrusted') : t('settings.subEphemeral')}</p>
        </div>
        <div class="dash-head-actions">
          <Button variant="outline" onClick={() => (history.length > 1 ? history.back() : go('/'))}>
            <Icon name="chevronLeft" />
            {t('settings.back')}
          </Button>
        </div>
      </div>

      {days !== null && days <= TOKEN_WARN_DAYS ? (
        <p class="error mg-banner" role="alert">
          {days <= 0 ? t('settings.tokenExpired') : t('settings.tokenExpires', { n: days, date: new Date(expiry!).toISOString().slice(0, 10) })}
        </p>
      ) : null}
      {unsynced ? (
        <div class="mg-confirm-box" role="alertdialog" aria-label={t('settings.unsynced', { n: unsynced.n })}>
          <p>{t('settings.unsynced', { n: unsynced.n })}</p>
          <div class="mg-actions">
            <Button onClick={() => void guarded(unsynced.run)}>{t('settings.tryAgain')}</Button>
            <Button variant="outline" onClick={() => { const r = unsynced.run; setUnsynced(null); void r(); }}>{t('settings.discard')}</Button>
          </div>
        </div>
      ) : null}
      <BackupReminder />

      <div class="mg-cols">
        <div class="mg-col">
          <Card title={t('settings.general')} subtitle={t('settings.generalSub')}>
            <div class="mg-sub">
              <h3>{t('settings.language')}</h3>
              <LangSwitch lang={app.settings.lang} onChange={app.changeLang} />
            </div>
            <div class="mg-sub">
              <h3>{t('settings.numberFormat')}</h3>
              <div class="mg-pair">
                <div class="field">
                  <label>
                    <span>{t('settings.decimal')}</span>
                    <select value={nf.decimal} onChange={(e) => setFormat({ decimal: e.currentTarget.value as NumberFormat['decimal'] })}>
                      {DECIMALS.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </label>
                </div>
                <div class="field">
                  <label>
                    <span>{t('settings.group')}</span>
                    <select value={nf.group} onChange={(e) => setFormat({ group: e.currentTarget.value as NumberFormat['group'] })}>
                      {GROUPS.map((g) => <option key={g} value={g}>{g === '' ? t('settings.groupNone') : g === ' ' ? t('settings.groupSpace') : g}</option>)}
                    </select>
                  </label>
                </div>
              </div>
              <small class="mg-muted">{t('settings.formatExample', { value: formatAmount(123456789, 'USD', nf) })}</small>
            </div>
          </Card>

          <Card title={t('settings.appearance')} subtitle={t('settings.appearanceSub')}>
            <Segmented
              label={t('settings.theme')}
              value={theme}
              onChange={chooseTheme}
              class="mg-theme"
              options={[
                { value: 'light', label: t('settings.themeLight') },
                { value: 'dark', label: t('settings.themeDark') },
              ]}
            />
          </Card>

          <Card title={t('settings.device')} subtitle={trusted ? t('settings.deviceTrusted') : t('settings.deviceEphemeral')}>
            {modeFailed ? <p class="error" role="alert">{t('settings.wipeFailed', { steps: modeFailed.join(', ') })}</p> : null}
            <ErrorLine k={modeTask.err} />
            {trusted && confirm === 'ephemeral' ? (
              confirmBox(
                t('settings.toEphemeral'),
                t('settings.toEphemeralConfirm'),
                <Button disabled={modeTask.busy} onClick={() => void switchMode('ephemeral')}>{t('settings.toEphemeralYes')}</Button>,
                () => setConfirm(''),
              )
            ) : trusted ? (
              <Button variant="outline" onClick={() => setConfirm('ephemeral')}>{t('settings.toEphemeral')}</Button>
            ) : (
              <Button variant="outline" disabled={modeTask.busy} onClick={() => void switchMode('trusted')}>{t('settings.toTrusted')}</Button>
            )}
            <div class="mg-sub">
              <h3>{t('settings.wipe')}</h3>
              {confirm === 'wipe' ? (
                confirmBox(
                  t('settings.wipe'),
                  t('settings.wipeConfirm'),
                  <Button class="danger" disabled={wipeTask.busy} onClick={() => void wipe()}>{t('settings.wipeYes')}</Button>,
                  () => setConfirm(''),
                  <ErrorLine k={wipeTask.err} />,
                )
              ) : (
                <Button variant="outline" class="mg-danger-outline" onClick={() => setConfirm('wipe')}>{t('settings.wipe')}</Button>
              )}
            </div>
          </Card>

          {admin ? (
            <Card title={t('settings.manage')}>
              <ul class="mg-links">
                <li>
                  <a href="#/people">
                    <span class="mg-icon sm tone-blue" aria-hidden="true"><Icon name="people" size={18} /></span>
                    <span>{t('settings.people')}</span>
                    <Icon name="chevronRight" />
                  </a>
                </li>
                <li>
                  <a href="#/import">
                    <span class="mg-icon sm tone-purple" aria-hidden="true"><Icon name="download" size={18} /></span>
                    <span>{t('settings.import')}</span>
                    <Icon name="chevronRight" />
                  </a>
                </li>
              </ul>
            </Card>
          ) : null}
        </div>

        <div class="mg-col">
          <Card title={t('settings.security')} subtitle={t('settings.securitySub')}>
            <div class="mg-sub first">
              <h3>{t('settings.changePw')}</h3>
              <form class="mg-form" onSubmit={(e) => { e.preventDefault(); void changePw(); }}>
                <Field label={t('pw.new')} type="password" autoComplete="new-password" value={pw} onInput={setPw} hint={t('pw.hint')} />
                <Field label={t('pw.confirm')} type="password" autoComplete="new-password" value={pw2} onInput={setPw2} />
                <ErrorLine k={pwTask.err} />
                <div class="mg-actions">
                  <Button type="submit" disabled={pwTask.busy}>{pwTask.busy ? t('common.working') : t('settings.changePwBtn')}</Button>
                </div>
              </form>
              {newCode ? (
                <div class="mg-secret">
                  <p class="ok" role="status">{t('settings.changePwDone')}</p>
                  <CopyBox text={newCode} />
                </div>
              ) : null}
            </div>

            <div class="mg-sub">
              <h3>{t('settings.loginCode')}</h3>
              <Button variant="outline" onClick={() => void showCode()}>
                {shownCode !== null || codeMsg ? t('settings.codeHide') : t('settings.showCode')}
              </Button>
              {shownCode !== null ? <div class="mg-secret"><CopyBox text={shownCode} /></div> : null}
              {codeMsg ? <p class="note">{t(codeMsg)}</p> : null}
            </div>

            {trusted ? (
              <div class="mg-sub">
                <h3>{t('settings.pin')}</h3>
                <p class="mg-muted">{pinOn ? t('settings.pinIsOn') : t('settings.pinIsOff')}</p>
                <ErrorLine k={pinTask.err} />
                {pinMsg ? <p class="error" role="alert">{t(pinMsg)}</p> : null}
                {pinOn ? (
                  <Button variant="outline" disabled={pinTask.busy} onClick={() => void turnPinOff()}>{t('settings.pinTurnOff')}</Button>
                ) : !hasLogin ? (
                  <p class="note">{t('settings.pinNeedsCode')}</p>
                ) : pinForm ? (
                  <form class="mg-form" onSubmit={(e) => { e.preventDefault(); void turnPinOn(); }}>
                    <Field label={t('lock.pin')} type="password" inputMode="numeric" autoComplete="off" value={pin} onInput={setPin} hint={t('lock.pinOptional')} />
                    <Field label={t('lock.password')} type="password" autoComplete="current-password" value={pinPw} onInput={setPinPw} />
                    <div class="mg-actions">
                      <Button type="submit" disabled={pinTask.busy}>{t('settings.pinTurnOn')}</Button>
                      <Button variant="outline" onClick={() => setPinForm(false)}>{t('common.cancel')}</Button>
                    </div>
                  </form>
                ) : (
                  <Button variant="outline" onClick={() => setPinForm(true)}>{t('settings.pinTurnOn')}</Button>
                )}
              </div>
            ) : null}
          </Card>

          <Card title={t('settings.backups')} subtitle={t('settings.backupsSub')}>
            <ErrorLine k={backupTask.err ? 'settings.backupFailed' : ''} />
            {done ? <p class="ok" role="status">{t('settings.backupDone')}</p> : null}
            <div class="mg-backups">
              <Button variant="outline" disabled={backupTask.busy} onClick={() => askBackup('readable')}>
                <Icon name="download" />
                {t('settings.backupReadable')}
              </Button>
              <Button variant="outline" disabled={backupTask.busy} onClick={() => askBackup('encrypted')}>
                <Icon name="lock" />
                {t('settings.backupEncrypted')}
              </Button>
              {spaces.length > 1 ? (
                <div class="field">
                  <label>
                    <span>{t('settings.backupSpace')}</span>
                    <select value={selected} onChange={(e) => setSpaceId(e.currentTarget.value)}>
                      {spaces.map((id) => <option key={id} value={id}>{engine.state(id).meta?.name ?? id}</option>)}
                    </select>
                  </label>
                </div>
              ) : null}
              <Button variant="outline" disabled={backupTask.busy || !selected} onClick={() => askBackup('excel')}>
                <Icon name="reports" />
                {t('settings.backupExcel')}
              </Button>
            </div>
            {confirmDownload
              ? confirmBox(
                  t('settings.downloadWarnTitle'),
                  t('settings.downloadWarn'),
                  <Button disabled={backupTask.busy} onClick={() => void backup(confirmDownload)}>{t('settings.downloadAnyway')}</Button>,
                  () => setConfirmDownload(null),
                )
              : null}
          </Card>

          {admin ? (
            <Card title={t('settings.token')} subtitle={t('settings.tokenSub')}>
              <form class="mg-form" onSubmit={(e) => { e.preventDefault(); void updateTokenNow(); }}>
                <Field label={t('settings.tokenNew')} type="password" autoComplete="off" value={token} onInput={setToken} />
                <ErrorLine k={tokenTask.err} />
                <div class="mg-actions">
                  <Button type="submit" disabled={tokenTask.busy}>{tokenTask.busy ? t('common.working') : t('settings.tokenSave')}</Button>
                </div>
              </form>
              {tokenCode ? (
                <div class="mg-secret">
                  <p class="ok" role="status">{t('settings.tokenDone')}</p>
                  <CopyBox text={tokenCode} />
                </div>
              ) : null}
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
