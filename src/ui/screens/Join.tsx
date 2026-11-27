import { useState } from 'preact/hooks';
import { t, type MsgKey } from '../../i18n';
import { formatSecret, normalizeSecret } from '../../vault/codes';
import { acceptInvite, type Session } from '../../vault/vault';
import { Card, checkPasswords, CopyBox, ErrorLine, Field, LangSwitch, useIdleExpiry } from '../components/bits';
import { errorKey } from '../errors';
import { getRemoteFactory } from '../remoteFactory';
import { go } from '../router';
import { useApp, vaultDeviceId } from '../store';

export function Join() {
  const app = useApp();
  const [code, setCode] = useState('');
  const [secret, setSecret] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<MsgKey | ''>('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ session: Session; loginCode: string } | null>(null);

  useIdleExpiry(!!done, () => {
    setDone(null);
    setPw('');
    setPw2('');
    setCode('');
    setSecret('');
  });

  const norm = normalizeSecret(secret);

  async function submit() {
    if (!code.trim()) return setErr('err.required');
    if (!norm) return setErr('err.invalidSecret');
    const bad = checkPasswords(pw, pw2);
    if (bad) return setErr(bad);
    setBusy(true);
    setErr('');
    try {
      setDone(await acceptInvite(code.trim(), secret, pw, getRemoteFactory(), { deviceId: vaultDeviceId() }));
    } catch (e) {
      setErr(errorKey(e, 'secret'));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Card title={t('join.loginCodeTitle')}>
        <p>{t('setup.loginCodeInfo')}</p>
        <CopyBox text={done.loginCode} />
        <button
          type="button"
          onClick={async () => {
            await app.startSession(done.session, { loginCode: done.loginCode });
            go('/');
          }}
        >
          {t('common.continue')}
        </button>
      </Card>
    );
  }

  return (
    <Card title={t('join.title')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('join.code')} multiline value={code} onInput={setCode} />
        <Field
          label={t('join.secret')}
          value={secret}
          onInput={setSecret}
          hint={norm ? t('join.secretReads', { value: formatSecret(norm) }) : t('join.secretHint')}
        />
        <Field label={t('pw.new')} type="password" autoComplete="new-password" value={pw} onInput={setPw} hint={t('pw.hint')} />
        <Field label={t('pw.confirm')} type="password" autoComplete="new-password" value={pw2} onInput={setPw2} />
        <ErrorLine k={err} />
        <div class="row">
          <button type="submit" disabled={busy}>{busy ? t('common.working') : t('join.submit')}</button>
          <a href="#/lock">{t('common.back')}</a>
        </div>
      </form>
      <div class="auth-foot">
        <LangSwitch lang={app.settings.lang} onChange={app.changeLang} />
      </div>
    </Card>
  );
}
