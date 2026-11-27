import { useEffect, useState } from 'preact/hooks';
import type { Currency } from '../../core/money';
import { defaultCategories } from '../../domain/defaults';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { createInvite, createSpace } from '../../vault/vault';
import { CopyBox, ErrorLine, Field } from '../components/bits';
import { parseInt10, useTask } from '../components/forms';
import { userSpaceIds } from '../ctx';
import { useApp } from '../store';
import type { MsgKey } from '../../i18n';

const COMMON_CURRENCIES = ['EUR', 'TRY', 'USD', 'GBP'];

interface Invite {
  name: string;
  code: string;
  secret: string;
}
interface Created {
  pending: string[];
  mismatched: string[];
}

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function People() {
  const app = useApp();
  const { session, engine } = app;
  const [, force] = useState(0);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  const [userName, setUserName] = useState('');
  const [userSpaces, setUserSpaces] = useState<ID[]>([]);
  const [spaceName, setSpaceName] = useState('');
  const [kind, setKind] = useState<'personal' | 'shared'>('personal');
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [extra, setExtra] = useState('');
  const [startDay, setStartDay] = useState('1');
  const [members, setMembers] = useState<ID[]>([]);
  const [formErr, setFormErr] = useState<MsgKey | ''>('');

  const inviteTask = useTask();
  const spaceTask = useTask();

  useEffect(() => engine?.subscribe(() => force((n) => n + 1)), [engine]);
  useEffect(() => {
    void app.refreshGrants();
  }, [session]);

  if (!session || !engine || session.role !== 'admin' || !session.keyFile.adminSpaceId) return null;
  const adminSpaceId = session.keyFile.adminSpaceId;
  const users = Object.values(engine.state(adminSpaceId).user).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const spaces = userSpaceIds(session);
  const spaceLabel = (id: ID) => engine.state(id).meta?.name ?? id;
  const nameOf = (id: ID) => users.find((u) => u.id === id)?.displayName ?? id;
  const grants = app.grants;

  async function newUser() {
    if (!userName.trim()) return setFormErr('err.required');
    setFormErr('');
    const r = await inviteTask.run(async () => {
      const res = await createInvite(session!, { displayName: userName.trim(), spaceIds: userSpaces });
      await engine!.syncOnce();
      return res;
    });
    if (r.ok) {
      setInvite({ name: userName.trim(), code: r.value.code, secret: r.value.secret });
      setUserName('');
      setUserSpaces([]);
    }
  }

  async function reset(id: ID, name: string) {
    const r = await inviteTask.run(async () => {
      const res = await createInvite(session!, { userId: id, displayName: name });
      await engine!.syncOnce();
      return res;
    });
    if (r.ok) setInvite({ name, code: r.value.code, secret: r.value.secret });
  }

  function addCurrency() {
    const c = extra.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) return setFormErr('err.invalidCurrency');
    setFormErr('');
    if (!currencies.includes(c)) setCurrencies([...currencies, c]);
    setExtra('');
  }

  async function newSpace() {
    const day = parseInt10(startDay);
    if (!spaceName.trim()) return setFormErr('err.required');
    if (currencies.length === 0) return setFormErr('people.noCurrency');
    if (day === null || day < 1 || day > 31) return setFormErr('err.invalidDay');
    setFormErr('');
    const r = await spaceTask.run(async () => {
      const res = await createSpace(session!, {
        name: spaceName.trim(), kind, currencies, baseCurrency: currencies[0], periodStartDay: day, memberIds: members,
        categories: defaultCategories(app.settings.lang),
      });
      await engine!.syncOnce();
      await app.refreshGrants();
      return res;
    });
    if (r.ok) {
      setCreated({ pending: r.value.pendingMembers.map(nameOf), mismatched: r.value.mismatchedMembers.map(nameOf) });
      setSpaceName('');
      setCurrencies([]);
      setMembers([]);
    }
  }

  if (invite) {
    return (
      <div class="card">
        <h2 class="page-title">{t('people.inviteTitle', { name: invite.name })}</h2>
        <h2>{t('people.inviteCode')}</h2>
        <CopyBox text={invite.code} />
        <h2>{t('people.inviteSecret')}</h2>
        <CopyBox text={invite.secret} />
        <p class="note">{t('people.inviteNote')}</p>
        <button type="button" onClick={() => setInvite(null)}>{t('people.done')}</button>
      </div>
    );
  }

  return (
    <div class="card">
      <h2 class="page-title">{t('people.title')}</h2>
      <p><a href="#/settings">{t('settings.back')}</a></p>

      <section class="section">
        <h2>{t('people.users')}</h2>
        {users.length === 0 ? <p class="note">{t('people.noUsers')}</p> : null}
        <ul class="list">
          {users.map((u) => {
            const names = (u.spaceIds ?? []).filter((id) => id !== adminSpaceId).map(spaceLabel);
            return (
              <li key={u.id} data-testid={`user-${u.id}`}>
                <div class="spread">
                  <span>
                    {u.displayName} <small>({u.role === 'admin' ? t('people.admin') : t('people.member')})</small>
                    {grants?.pending.includes(u.id) ? <span class="badge">{t('people.pending')}</span> : null}
                    {grants?.mismatched.includes(u.id) ? <span class="badge">{t('people.mismatch')}</span> : null}
                    <br />
                    <small>{names.length > 0 ? names.join(', ') : t('people.noSpaces')}</small>
                  </span>
                  {u.role !== 'admin' && u.id !== session.userId ? (
                    <button type="button" class="secondary" disabled={inviteTask.busy} onClick={() => void reset(u.id, u.displayName)}>
                      {t('people.reset')}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        <ErrorLine k={inviteTask.err} />
      </section>

      <section class="section">
        <h2>{t('people.newUser')}</h2>
        <form onSubmit={(e) => { e.preventDefault(); void newUser(); }}>
          <Field label={t('setup.name')} value={userName} onInput={setUserName} />
          <fieldset>
            <legend>{t('people.spaces')}</legend>
            {spaces.map((id) => (
              <label class="check" key={id}>
                <input type="checkbox" checked={userSpaces.includes(id)} onChange={() => setUserSpaces(toggle(userSpaces, id))} />
                <span>{spaceLabel(id)}</span>
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={inviteTask.busy}>{inviteTask.busy ? t('common.working') : t('people.create')}</button>
        </form>
      </section>

      <section class="section">
        <h2>{t('people.newSpace')}</h2>
        <form onSubmit={(e) => { e.preventDefault(); void newSpace(); }}>
          <Field label={t('people.spaceName')} value={spaceName} onInput={setSpaceName} />
          <div class="field">
            <label>
              <span>{t('people.kind')}</span>
              <select value={kind} onChange={(e) => setKind(e.currentTarget.value as 'personal' | 'shared')}>
                <option value="personal">{t('people.personal')}</option>
                <option value="shared">{t('people.shared')}</option>
              </select>
            </label>
          </div>
          <fieldset>
            <legend>{t('people.currencies')}</legend>
            {[...COMMON_CURRENCIES, ...currencies.filter((c) => !COMMON_CURRENCIES.includes(c))].map((c) => (
              <label class="check" key={c}>
                <input type="checkbox" checked={currencies.includes(c)} onChange={() => setCurrencies(toggle(currencies, c))} />
                <span>{c}</span>
              </label>
            ))}
            <div class="row">
              <Field label={t('people.otherCurrency')} value={extra} onInput={setExtra} />
              <button type="button" class="secondary" onClick={addCurrency}>{t('people.addCurrency')}</button>
            </div>
          </fieldset>
          <Field label={t('setup.startDay')} inputMode="numeric" value={startDay} onInput={setStartDay} />
          <fieldset>
            <legend>{t('people.members')}</legend>
            {users.map((u) => (
              <label class="check" key={u.id}>
                <input type="checkbox" checked={members.includes(u.id)} onChange={() => setMembers(toggle(members, u.id))} />
                <span>{u.displayName}</span>
              </label>
            ))}
          </fieldset>
          <ErrorLine k={formErr || spaceTask.err} />
          <button type="submit" disabled={spaceTask.busy}>{spaceTask.busy ? t('common.working') : t('people.create')}</button>
        </form>
        {created ? (
          <div role="status">
            <p class="ok">{t('people.spaceCreated')}</p>
            {created.pending.length > 0 ? <p class="note">{t('people.pendingNote', { names: created.pending.join(', ') })}</p> : null}
            {created.mismatched.length > 0 ? <p class="error" role="alert">{t('people.mismatchNote', { names: created.mismatched.join(', ') })}</p> : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
