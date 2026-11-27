import { useEffect, useState } from 'preact/hooks';
import { t, type MsgKey } from '../../i18n';
import { RemoteError } from '../../storage/remote';
import { changePassword, unlock, unlockWithNewToken, unlockWithRecovery, type Session } from '../../vault/vault';
import { Card, checkPasswords, CopyBox, ErrorLine, Field, LangSwitch, useIdleExpiry } from '../components/bits';
import { errorKey } from '../errors';
import { clearPin, enablePin, hasPin, PinError, unlockWithPin, validPin } from '../pin';
import { getRemoteFactory } from '../remoteFactory';
import { go } from '../router';
import { useApp, vaultDeviceId } from '../store';
import { Icon } from '../icons';

export function Lock() {
  const app = useApp();
  const [view, setView] = useState<'main' | 'recovery'>('main');
  if (!app.configured) return <ModeChoice />;
  if (view === 'recovery') return <Recovery onBack={() => setView('main')} />;
  return <LockMain onRecovery={() => setView('recovery')} />;
}

const isAuth = (e: unknown) => e instanceof RemoteError && e.code === 'auth';

export function ModeChoice() {
  const app = useApp();
  return (
    <Card title={t('lock.modeQuestion')}>
      <div class="auth-options">
        <button type="button" class="auth-option" onClick={() => app.chooseMode('trusted')}>
          <span class="auth-option-icon" aria-hidden="true"><Icon name="lock" /></span>
          <span class="auth-option-text">
            <strong>{t('lock.modeOwn')}</strong>
            <small>{t('lock.modeOwnHint')}</small>
          </span>
        </button>
        <button type="button" class="auth-option" onClick={() => app.chooseMode('ephemeral')}>
          <span class="auth-option-icon" aria-hidden="true"><Icon name="people" /></span>
          <span class="auth-option-text">
            <strong>{t('lock.modeShared')}</strong>
            <small>{t('lock.noTraceNote')}</small>
          </span>
        </button>
      </div>
      <div class="auth-foot">
        <LangSwitch lang={app.settings.lang} onChange={app.changeLang} />
      </div>
    </Card>
  );
}

function LockMain({ onRecovery }: { onRecovery: () => void }) {
  const app = useApp();
  const trusted = app.settings.mode === 'trusted';
  const cache = app.deviceCache();
  const [stored, setStored] = useState<string | null | undefined>(trusted ? undefined : null);
  const [pinOn, setPinOn] = useState(false);
  const [otherCode, setOtherCode] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pinEntry, setPinEntry] = useState('');
  const [remember, setRemember] = useState(true);
  const [err, setErr] = useState<MsgKey | ''>('');
  const [pinMsg, setPinMsg] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  /** the token inside the login code was rejected: offer to continue with a new one (admin) */
  const [tokenRejected, setTokenRejected] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [tokenErr, setTokenErr] = useState<MsgKey | ''>('');
  const [renewed, setRenewed] = useState<{ session: Session; loginCode: string } | null>(null);

  useIdleExpiry(!!renewed, () => setRenewed(null));

  useEffect(() => {
    if (!trusted || !cache) return;
    let live = true;
    (async () => {
      try {
        const c = await cache.get<string>('login');
        const p = await hasPin(cache);
        if (live) {
          setStored(typeof c === 'string' ? c : null);
          setPinOn(p);
        }
      } catch {
        if (live) setStored(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [trusted]);

  if (stored === undefined) return <Card title={t('lock.title')}>{t('common.working')}</Card>;

  const useStored = trusted && !!stored && !otherCode;

  async function finish(session: Session, loginCode: string, pinToSet = '', password = '') {
    if (cache && trusted && !remember && !useStored) {
      try {
        await cache.del('login');
        await clearPin(cache);
      } catch {
        /* storage unavailable */
      }
    }
    await app.startSession(session, { loginCode: trusted && (remember || useStored) ? loginCode : undefined,
      pin: trusted && pinToSet && (remember || useStored) ? { pin: pinToSet, password } : undefined,
    });
    go('/');
  }

  async function doUnlock(loginCode: string, password: string) {
    setBusy(true);
    setErr('');
    setPinMsg('');
    try {
      const wantPin = trusted && !useStored ? newPin : trusted && !pinOn ? newPin : '';
      if (wantPin && !validPin(wantPin)) {
        setPinMsg(t('lock.pinInvalid'));
        return;
      }
      const session = await unlock(loginCode.trim(), password, getRemoteFactory(), { deviceId: vaultDeviceId() });
      if (cache && trusted) {
        try {
          if (!useStored) await clearPin(cache); // a PIN belongs to the login it was set for
        } catch {
          /* storage unavailable: no PIN */
        }
      }
      await finish(session, loginCode.trim(), wantPin, password);
    } catch (e) {
      if (isAuth(e)) setTokenRejected(true);
      setErr(errorKey(e, 'password'));
    } finally {
      setBusy(false);
    }
  }

  async function doPin() {
    if (!cache || !stored) return;
    setBusy(true);
    setErr('');
    setPinMsg('');
    try {
      const password = await unlockWithPin(cache, pinEntry);
      const session = await unlock(stored, password, getRemoteFactory(), { deviceId: vaultDeviceId() });
      await finish(session, stored);
    } catch (e) {
      if (e instanceof PinError) {
        if (e.left === 0) {
          setPinOn(false);
          setPinMsg(t('lock.pinWiped'));
        } else setPinMsg(t('lock.pinWrong', { n: e.left }));
      } else {
        if (isAuth(e)) {
          setTokenRejected(true);
          setUsePassword(true); // the new-token form needs the password
        }
        setErr(errorKey(e, 'password'));
      }
    } finally {
      setPinEntry('');
      setBusy(false);
    }
  }

  async function doNewToken() {
    const loginCode = (useStored ? stored! : code).trim();
    setBusy(true);
    setTokenErr('');
    try {
      const r = await unlockWithNewToken(loginCode, pw, newToken.trim(), getRemoteFactory(), { deviceId: vaultDeviceId() });
      setNewToken('');
      setRenewed(r); // the old login code no longer works: show the new one before continuing
    } catch (e) {
      setTokenErr(errorKey(e, 'password'));
    } finally {
      setBusy(false);
    }
  }

  async function doForget() {
    const r = await app.forgetDevice();
    setInfo(r.ok ? t('lock.forgetDone') : t('lock.forgetFailed', { steps: r.failed.join(', ') }));
  }

  const showPin = useStored && pinOn && !usePassword;

  if (renewed) {
    return (
      <Card title={t('setup.loginCodeTitle')}>
        <p>{t('setup.loginCodeInfo')}</p>
        <CopyBox text={renewed.loginCode} />
        <button
          type="button"
          onClick={() => {
            const r = renewed;
            setRenewed(null);
            // the new login code replaces the remembered one (startSession drops the PIN of the old code)
            void finish(r.session, r.loginCode);
          }}
        >
          {t('common.continue')}
        </button>
      </Card>
    );
  }

  return (
    <Card title={t('lock.title')}>
      {!trusted ? <p class="note">{t('lock.noTraceNote')}</p> : null}
      {showPin ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void doPin();
          }}
        >
          <Field label={t('lock.pin')} type="password" inputMode="numeric" value={pinEntry} onInput={setPinEntry} />
          {pinMsg ? <p class="error" role="alert">{pinMsg}</p> : null}
          <ErrorLine k={err} />
          <div class="row">
            <button type="submit" disabled={busy || pinEntry === ''}>{t('lock.unlockPin')}</button>
            <button type="button" class="link" onClick={() => setUsePassword(true)}>{t('lock.usePassword')}</button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void doUnlock(useStored ? stored! : code, pw);
          }}
        >
          {!useStored ? (
            <Field label={t('lock.loginCode')} multiline value={code} onInput={setCode} hint={t('lock.loginCodeHint')} />
          ) : null}
          <Field label={t('lock.password')} type="password" autoComplete="current-password" value={pw} onInput={setPw} />
          {trusted && !useStored ? (
            <label class="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} />
              <span>{t('lock.remember')}</span>
            </label>
          ) : null}
          {trusted && (!useStored || !pinOn) && (remember || useStored) ? (
            <Field label={t('lock.pinOptional')} type="password" inputMode="numeric" value={newPin} onInput={setNewPin} />
          ) : null}
          {pinMsg ? <p class="error" role="alert">{pinMsg}</p> : null}
          <ErrorLine k={err} />
          <div class="row">
            <button type="submit" disabled={busy || pw === '' || (!useStored && code.trim() === '')}>
              {t('lock.unlock')}
            </button>
            {useStored ? (
              <button type="button" class="link" onClick={() => setOtherCode(true)}>{t('lock.otherCode')}</button>
            ) : null}
          </div>
        </form>
      )}
      {tokenRejected && !showPin ? (
        <form
          class="auth-token"
          onSubmit={(e) => {
            e.preventDefault();
            void doNewToken();
          }}
        >
          <p class="note">{t('lock.tokenRejected')}</p>
          <Field label={t('lock.newToken')} type="password" value={newToken} onInput={setNewToken} />
          <ErrorLine k={tokenErr} />
          <button type="submit" disabled={busy || newToken.trim() === '' || pw === '' || (!useStored && code.trim() === '')}>
            {t('lock.newTokenSubmit')}
          </button>
        </form>
      ) : null}
      <div class="auth-links">
        <button type="button" class="link" onClick={onRecovery}>{t('lock.useRecovery')}</button>
        <a href="#/setup">{t('lock.firstTime')}</a>
        <a href="#/join">{t('lock.haveInvite')}</a>
        {trusted ? <button type="button" class="link" onClick={() => void doForget()}>{t('lock.forget')}</button> : null}
        {info ? <p class="ok" role="status">{info}</p> : null}
      </div>
      <div class="auth-foot">
        <LangSwitch lang={app.settings.lang} onChange={app.changeLang} />
      </div>
    </Card>
  );
}

function Recovery({ onBack }: { onBack: () => void }) {
  const app = useApp();
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [phrase, setPhrase] = useState('');
  const [session, setSession] = useState<Session | null>(null);
  const [loginCode, setLoginCode] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<MsgKey | ''>('');
  const [busy, setBusy] = useState(false);

  useIdleExpiry(!!session, () => {
    setSession(null);
    setLoginCode('');
    setPw('');
    setPw2('');
    setToken('');
    setPhrase('');
  });

  async function recover() {
    if (!owner.trim() || !repo.trim() || !token.trim() || !phrase.trim()) return setErr('err.required');
    setBusy(true);
    setErr('');
    try {
      setSession(await unlockWithRecovery({ phrase, owner: owner.trim(), repo: repo.trim(), token: token.trim(), deviceId: vaultDeviceId() }, getRemoteFactory()));
    } catch (e) {
      setErr(errorKey(e, 'phrase'));
    } finally {
      setBusy(false);
    }
  }

  async function savePassword() {
    const bad = checkPasswords(pw, pw2);
    if (bad) return setErr(bad);
    setBusy(true);
    setErr('');
    try {
      setLoginCode(await changePassword(session!, pw));
    } catch (e) {
      setErr(errorKey(e, 'password'));
    } finally {
      setBusy(false);
    }
  }

  if (session && loginCode) {
    return (
      <Card title={t('setup.loginCodeTitle')}>
        <p>{t('setup.loginCodeInfo')}</p>
        <CopyBox text={loginCode} />
        <button
          type="button"
          onClick={async () => {
            await app.startSession(session, { loginCode });
            go('/');
          }}
        >
          {t('common.continue')}
        </button>
      </Card>
    );
  }

  if (session) {
    // forced: nothing else is reachable until a new password is set
    return (
      <Card title={t('rec.newPwTitle')}>
        <p>{t('rec.newPwIntro')}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void savePassword();
          }}
        >
          <Field label={t('pw.new')} type="password" autoComplete="new-password" value={pw} onInput={setPw} hint={t('pw.hint')} />
          <Field label={t('pw.confirm')} type="password" autoComplete="new-password" value={pw2} onInput={setPw2} />
          <ErrorLine k={err} />
          <button type="submit" disabled={busy}>{t('rec.save')}</button>
        </form>
      </Card>
    );
  }

  return (
    <Card title={t('rec.title')}>
      <p>{t('rec.intro')}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void recover();
        }}
      >
        <Field label={t('gh.owner')} value={owner} onInput={setOwner} />
        <Field label={t('gh.repo')} value={repo} onInput={setRepo} />
        <Field label={t('gh.token')} type="password" value={token} onInput={setToken} />
        <Field label={t('rec.phrase')} multiline value={phrase} onInput={setPhrase} />
        <ErrorLine k={err} />
        <div class="row">
          <button type="submit" disabled={busy}>{t('rec.submit')}</button>
          <button type="button" class="link" onClick={onBack}>{t('common.back')}</button>
        </div>
      </form>
    </Card>
  );
}
