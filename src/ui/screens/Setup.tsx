import { useEffect, useState } from 'preact/hooks';
import { t, type MsgKey } from '../../i18n';
import { defaultCategories } from '../../domain/defaults';
import { newId } from '../../core/ids';
import { createVault } from '../../vault/vault';
import { Card, checkPasswords, CopyBox, ErrorLine, Field, LangSwitch } from '../components/bits';
import { errorKey } from '../errors';
import { getRemoteFactory } from '../remoteFactory';
import { go } from '../router';
import { getState, setNotice, setOnboarding, useApp, vaultDeviceId } from '../store';

const TOTAL = 4;

export function Setup() {
  const app = useApp();
  const [step, setStep] = useState(0); // 0 lang, 1 repo, 2 account, 3 space, 4 phrase, 5 login code
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [space, setSpace] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [day, setDay] = useState('26');
  const [err, setErr] = useState<MsgKey | ''>('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOnboarding(true);
    return () => setOnboarding(false);
  }, []);
  const [phrase, setPhrase] = useState('');
  const [loginCode, setLoginCode] = useState('');
  const [wrote, setWrote] = useState(false);

  const next = () => {
    setErr('');
    setStep((s) => s + 1);
  };
  const back = () => {
    setErr('');
    setStep((s) => s - 1);
  };
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v);
    setChecked(false);
  };

  async function check() {
    if (!owner.trim() || !repo.trim() || !token.trim()) return setErr('err.required');
    setChecking(true);
    setErr('');
    try {
      const info = await getRemoteFactory()(owner.trim(), repo.trim(), token.trim()).info();
      if (info.isPrivate !== true) setErr('err.publicRepo');
      else setChecked(true);
    } catch (e) {
      setErr(errorKey(e));
    } finally {
      setChecking(false);
    }
  }

  function account() {
    if (!name.trim()) return setErr('err.required');
    const bad = checkPasswords(pw, pw2);
    if (bad) return setErr(bad);
    next();
  }

  async function create() {
    const d = Number(day);
    if (!space.trim()) return setErr('err.required');
    if (!/^[A-Za-z]{3}$/.test(currency.trim())) return setErr('err.invalidCurrency');
    if (!Number.isInteger(d) || d < 1 || d > 31) return setErr('err.invalidDay');
    setBusy(true);
    setErr('');
    try {
      const remote = getRemoteFactory()(owner.trim(), repo.trim(), token.trim());
      const res = await createVault({
        remote,
        owner: owner.trim(),
        repo: repo.trim(),
        token: token.trim(),
        adminName: name.trim(),
        password: pw,
        firstSpace: { name: space.trim(), currency: currency.trim().toUpperCase(), periodStartDay: d },
        deviceId: vaultDeviceId(),
      });
      // the vault exists now: show the secrets first, whatever happens next
      setPhrase(res.recoveryPhrase);
      setLoginCode(res.loginCode);
      setStep(4);
      try {
        await app.startSession(res.session, { loginCode: res.loginCode });
        const { engine } = getState();
        const personal = Object.keys(res.session.keyFile.spaces).find((id) => id !== res.session.keyFile.adminSpaceId);
        if (engine && personal) {
          for (const c of defaultCategories(app.settings.lang)) await engine.record(personal, { op: 'put', type: 'category', key: newId(), data: { ...c } });
          await engine.syncOnce();
        }
      } catch (e) {
        setNotice(errorKey(e));
      }
    } catch (e) {
      setErr(errorKey(e));
    } finally {
      setBusy(false);
    }
  }

  const stepLabel = step < TOTAL ? <p class="ok">{t('setup.step', { n: step + 1, total: TOTAL })}</p> : null;

  if (step === 0) {
    return (
      <Card title={t('setup.langTitle')}>
        {stepLabel}
        <LangSwitch lang={app.settings.lang} onChange={app.changeLang} />
        <div class="row">
          <button type="button" onClick={next}>{t('common.next')}</button>
          <a href="#/lock">{t('common.back')}</a>
        </div>
      </Card>
    );
  }
  if (step === 1) {
    return (
      <Card title={t('setup.githubTitle')}>
        {stepLabel}
        <p>{t('setup.githubIntro')}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <Field label={t('gh.owner')} value={owner} onInput={edit(setOwner)} />
          <Field label={t('gh.repo')} value={repo} onInput={edit(setRepo)} />
          <Field label={t('gh.token')} type="password" value={token} onInput={edit(setToken)} />
          <ErrorLine k={err} />
          {checked ? <p class="ok" role="status">{t('setup.repoOk')}</p> : null}
          <div class="row">
            <button type="submit" class="secondary" disabled={checking}>{checking ? t('setup.checking') : t('setup.check')}</button>
            <button type="button" onClick={next} disabled={!checked}>{t('common.next')}</button>
            <button type="button" class="link" onClick={back}>{t('common.back')}</button>
          </div>
        </form>
      </Card>
    );
  }
  if (step === 2) {
    return (
      <Card title={t('setup.adminTitle')}>
        {stepLabel}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            account();
          }}
        >
          <Field label={t('setup.name')} value={name} onInput={setName} />
          <Field label={t('pw.new')} type="password" autoComplete="new-password" value={pw} onInput={setPw} hint={t('pw.hint')} />
          <Field label={t('pw.confirm')} type="password" autoComplete="new-password" value={pw2} onInput={setPw2} />
          <ErrorLine k={err} />
          <div class="row">
            <button type="submit">{t('common.next')}</button>
            <button type="button" class="link" onClick={back}>{t('common.back')}</button>
          </div>
        </form>
      </Card>
    );
  }
  if (step === 3) {
    return (
      <Card title={t('setup.spaceTitle')}>
        {stepLabel}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <Field label={t('setup.spaceName')} value={space} onInput={setSpace} />
          <Field label={t('setup.currency')} value={currency} onInput={setCurrency} />
          <Field label={t('setup.startDay')} inputMode="numeric" value={day} onInput={setDay} />
          <ErrorLine k={err} />
          {busy ? <p class="ok" role="status">{t('setup.creating')}</p> : null}
          <div class="row">
            <button type="submit" disabled={busy}>{t('setup.create')}</button>
            <button type="button" class="link" onClick={back} disabled={busy}>{t('common.back')}</button>
          </div>
        </form>
      </Card>
    );
  }
  if (step === 4) {
    return (
      <Card title={t('setup.phraseTitle')}>
        <p>{t('setup.phraseWarn')}</p>
        <p class="phrase">{phrase}</p>
        <label class="check">
          <input type="checkbox" checked={wrote} onChange={(e) => setWrote(e.currentTarget.checked)} />
          <span>{t('setup.wroteDown')}</span>
        </label>
        <button type="button" disabled={!wrote} onClick={() => {
          setPhrase('');
          setStep(5);
        }}>{t('common.continue')}</button>
      </Card>
    );
  }
  return (
    <Card title={t('setup.loginCodeTitle')}>
      <p>{t('setup.loginCodeInfo')}</p>
      <CopyBox text={loginCode} />
      <button type="button" onClick={() => go('/')}>{t('setup.finish')}</button>
    </Card>
  );
}
