import { useEffect, useRef, useState } from 'preact/hooks';
import type { Currency } from '../../core/money';
import { defaultCategories } from '../../domain/defaults';
import type { ID } from '../../domain/types';
import { t } from '../../i18n';
import { createInvite, createSpace } from '../../vault/vault';
import { CopyBox, ErrorLine, Field } from '../components/bits';
import { parseInt10, useTask } from '../components/forms';
import { personName, userSpaceIds } from '../ctx';
import { useApp } from '../store';
import { useBreakpoint } from '../hooks';
import { Icon } from '../icons';
import { Badge } from '../kit/Badge';
import { Button } from '../kit/Button';
import { Card } from '../kit/Card';
import { Empty } from '../kit/Empty';
import { Modal } from '../kit/Modal';
import { Sheet } from '../kit/Sheet';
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

  const bp = useBreakpoint();
  /** the button that opened the invite dialog (its own focus is lost while it is disabled): focus goes back to it */
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (invite || !trigger.current) return;
    const el = trigger.current;
    trigger.current = null;
    el.focus();
  }, [invite]);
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
  const nameOf = (id: ID) => personName(users.find((u) => u.id === id)?.displayName);
  const grants = app.grants;

  async function newUser() {
    if (!userName.trim()) return setFormErr('err.required');
    trigger.current = document.activeElement as HTMLElement | null;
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
    trigger.current = document.activeElement as HTMLElement | null;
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

  const initials = (n: string) =>
    n
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('');
  const Dialog = bp === 'phone' ? Sheet : Modal;

  return (
    <>
      {/* while the invite is shown, the page behind it is inert: only the dialog can be read or used; it closes
          only with Done (the code and secret are shown once) */}
      <div class="dash mg mg-people" aria-hidden={invite ? 'true' : undefined} inert={invite ? true : undefined}>
        <div class="dash-head">
          <div>
            <h2 class="dash-title">{t('people.title')}</h2>
            <p class="dash-period">{t('people.sub', { users: users.length, spaces: spaces.length })}</p>
          </div>
          <div class="dash-head-actions">
            <a class="k-btn outline" href="#/settings">{t('settings.back')}</a>
          </div>
        </div>

        <div class="dash-row mg-split even">
          <Card title={t('people.users')} subtitle={t('people.usersSub')}>
            {users.length === 0 ? <Empty icon="people" text={t('people.noUsers')} /> : null}
            <ul class="pp-grid">
              {users.map((u) => {
                const names = (u.spaceIds ?? []).filter((id) => id !== adminSpaceId).map(spaceLabel);
                return (
                  <li key={u.id} class="pp-item" data-testid={`user-${u.id}`}>
                    <div class="pp-item-head">
                      <span class="pp-avatar" aria-hidden="true">{initials(u.displayName)}</span>
                      <span class="pp-item-title">
                        <strong>{u.displayName}</strong>
                        <span class="pp-badges">
                          <Badge tone={u.role === 'admin' ? 'blue' : 'muted'}>{u.role === 'admin' ? t('people.admin') : t('people.member')}</Badge>
                          {grants?.pending.includes(u.id) ? <Badge tone="gold">{t('people.pending')}</Badge> : null}
                          {grants?.mismatched.includes(u.id) ? <Badge tone="coral">{t('people.mismatch')}</Badge> : null}
                        </span>
                      </span>
                    </div>
                    <p class="pp-meta">
                      <Icon name="wallet" size={16} />
                      <span>{names.length > 0 ? names.join(', ') : t('people.noSpaces')}</span>
                    </p>
                    {u.role !== 'admin' && u.id !== session.userId ? (
                      <div class="pp-foot">
                        <Button variant="outline" class="sm" disabled={inviteTask.busy} onClick={() => void reset(u.id, u.displayName)}>
                          {t('people.reset')}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <ErrorLine k={inviteTask.err} />
          </Card>

          <Card title={t('people.spacesTitle')} subtitle={t('people.spacesSub')}>
            <ul class="pp-grid">
              {spaces.map((id) => {
                const m = engine.state(id).meta;
                return (
                  <li key={id} class="pp-item" data-testid={`space-${id}`}>
                    <div class="pp-item-head">
                      <span class="mg-icon tone-blue" aria-hidden="true"><Icon name={m?.kind === 'shared' ? 'people' : 'wallet'} /></span>
                      <span class="pp-item-title">
                        <strong>{spaceLabel(id)}</strong>
                        <span class="pp-badges">
                          <Badge tone={m?.kind === 'shared' ? 'purple' : 'blue'}>{m?.kind === 'shared' ? t('people.shared') : t('people.personal')}</Badge>
                          {(m?.currencies ?? []).map((c) => <Badge key={c} tone="muted">{c}</Badge>)}
                        </span>
                      </span>
                    </div>
                    <p class="pp-meta">
                      <Icon name="calendar" size={16} />
                      <span>{t('people.startDayLine', { n: m?.periodStartDay ?? 1 })}</span>
                    </p>
                    <p class="pp-meta">
                      <Icon name="people" size={16} />
                      <span>{(m?.members ?? []).map((x) => x.displayName).join(', ') || t('people.noMembers')}</span>
                    </p>
                  </li>
                );
              })}
            </ul>
          </Card>
        </div>

        <div class="dash-row mg-split even">
          <Card title={t('people.newUser')} subtitle={t('people.newUserSub')} class="mg-form-card">
            <form class="mg-form" onSubmit={(e) => { e.preventDefault(); void newUser(); }}>
              <Field label={t('setup.name')} value={userName} onInput={setUserName} />
              <fieldset class="mg-fieldset">
                <legend>{t('people.spaces')}</legend>
                <div class="mg-checks">
                  {spaces.map((id) => (
                    <label class="mg-check-chip" key={id}>
                      <input type="checkbox" checked={userSpaces.includes(id)} onChange={() => setUserSpaces(toggle(userSpaces, id))} />
                      <span>{spaceLabel(id)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div class="mg-actions">
                <Button type="submit" disabled={inviteTask.busy}>{inviteTask.busy ? t('common.working') : t('people.create')}</Button>
              </div>
            </form>
          </Card>

          <Card title={t('people.newSpace')} subtitle={t('people.newSpaceSub')} class="mg-form-card">
            <form class="mg-form" onSubmit={(e) => { e.preventDefault(); void newSpace(); }}>
              <div class="mg-pair">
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
              </div>
              <fieldset class="mg-fieldset">
                <legend>{t('people.currencies')}</legend>
                <div class="mg-checks">
                  {[...COMMON_CURRENCIES, ...currencies.filter((c) => !COMMON_CURRENCIES.includes(c))].map((c) => (
                    <label class="mg-check-chip" key={c}>
                      <input type="checkbox" checked={currencies.includes(c)} onChange={() => setCurrencies(toggle(currencies, c))} />
                      <span>{c}</span>
                    </label>
                  ))}
                </div>
                <div class="mg-inline">
                  <Field label={t('people.otherCurrency')} value={extra} onInput={setExtra} />
                  <Button variant="outline" onClick={addCurrency}>{t('people.addCurrency')}</Button>
                </div>
              </fieldset>
              <Field label={t('setup.startDay')} inputMode="numeric" value={startDay} onInput={setStartDay} />
              <fieldset class="mg-fieldset">
                <legend>{t('people.members')}</legend>
                <div class="mg-checks">
                  {users.map((u) => (
                    <label class="mg-check-chip" key={u.id}>
                      <input type="checkbox" checked={members.includes(u.id)} onChange={() => setMembers(toggle(members, u.id))} />
                      <span>{u.displayName}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <ErrorLine k={formErr || spaceTask.err} />
              <div class="mg-actions">
                <Button type="submit" disabled={spaceTask.busy}>{spaceTask.busy ? t('common.working') : t('people.create')}</Button>
              </div>
            </form>
            {created ? (
              <div role="status" class="mg-status">
                <p class="ok">{t('people.spaceCreated')}</p>
                {created.pending.length > 0 ? <p class="note">{t('people.pendingNote', { names: created.pending.join(', ') })}</p> : null}
                {created.mismatched.length > 0 ? <p class="error" role="alert">{t('people.mismatchNote', { names: created.mismatched.join(', ') })}</p> : null}
              </div>
            ) : null}
          </Card>
        </div>
      </div>

      <Dialog open={!!invite} dismissible={false} title={invite ? t('people.inviteTitle', { name: invite.name }) : ''} onClose={() => setInvite(null)} class="pp-invite">
        {invite ? (
          <div class="pp-invite-body">
            <h3>{t('people.inviteCode')}</h3>
            <CopyBox text={invite.code} />
            <h3>{t('people.inviteSecret')}</h3>
            <CopyBox text={invite.secret} />
            <p class="note">{t('people.inviteNote')}</p>
            <div class="mg-actions">
              <Button onClick={() => setInvite(null)}>{t('people.done')}</Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
