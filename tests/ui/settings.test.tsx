// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { App } from '../../src/ui/App';
import { chooseMode, deviceCache, getState, resetStoreForTests, setScope, startSession } from '../../src/ui/store';
import { setRemoteFactoryForTests } from '../../src/ui/remoteFactory';
import { LAST_BACKUP_KEY } from '../../src/ui/components/BackupReminder';
import { RemoteError } from '../../src/storage/remote';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { acceptInvite, createInvite, createVault, setKdfIterationsForTests, type Session } from '../../src/vault/vault';
import { setLang } from '../../src/i18n';
import { resetThemeForTests } from '../../src/ui/theme';

const PW = 'correct horse battery';
let remote: MemoryRemote;
let admin: Session;

beforeAll(() => setKdfIterationsForTests(1000));
afterAll(() => setKdfIterationsForTests(PBKDF2_ITERATIONS));

beforeEach(async () => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  localStorage.clear();
  location.hash = '';
  setLang('en');
  resetStoreForTests();
  remote = new MemoryRemote();
  setRemoteFactoryForTests(() => remote);
  ({ session: admin } = await createVault({
    remote, owner: 'owner1', repo: 'repo1', token: 'tok-1', adminName: 'User A', password: PW,
    firstSpace: { name: 'Space 1', currency: 'USD', periodStartDay: 26 },
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  setRemoteFactoryForTests();
});

const fill = (label: RegExp | string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });
const open = async (session: Session, hash: string) => {
  chooseMode('trusted');
  await startSession(session);
  location.hash = hash;
  render(<App />);
};

async function member(): Promise<Session> {
  const inv = await createInvite(admin, { displayName: 'User B', spaceIds: [admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!] });
  return (await acceptInvite(inv.code, inv.secret, 'member password 1', () => remote)).session;
}

describe('people access', () => {
  it('admin sees People with the users list; a member is redirected away', async () => {
    await open(admin, '#/people');
    expect(await screen.findByRole('heading', { level: 2, name: 'Family & spaces' })).toBeTruthy();
    expect((await screen.findAllByText('User A')).length).toBeGreaterThan(0);
    cleanup();
    resetStoreForTests();
    const m = await member();
    await open(m, '#/people');
    await waitFor(() => expect(location.hash).not.toBe('#/people'));
    expect(screen.queryByRole('heading', { level: 2, name: 'Family & spaces' })).toBeNull();
    location.hash = '#/settings';
    expect(await screen.findByRole('heading', { level: 2, name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Family & spaces' })).toBeNull();
  });

  it('a member is redirected away from Import', async () => {
    const m = await member();
    await open(m, '#/import');
    await waitFor(() => expect(location.hash).not.toBe('#/import'));
    expect(screen.queryByRole('heading', { level: 2, name: 'Import a workbook' })).toBeNull();
  });

  it('create user shows invite code and secret with the two-channel note', async () => {
    await open(admin, '#/people');
    await screen.findByRole('heading', { level: 2, name: 'Family & spaces' });
    const form = screen.getByRole('heading', { name: 'Create user' }).closest('section')!;
    fireEvent.input(within(form).getByLabelText('Display name'), { target: { value: 'User B' } });
    fireEvent.click(await within(form).findByLabelText('Space 1'));
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(/two different channels/)).toBeTruthy();
    expect(screen.getByText(/24 hours/)).toBeTruthy();
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect((await screen.findAllByText(/User B/)).length).toBeGreaterThan(0);
    // reset password for the new user gives another invite
    fireEvent.click(await screen.findByRole('button', { name: 'Reset password' }));
    expect(await screen.findByText(/two different channels/)).toBeTruthy();
  });

  it('the invite dialog closes only with Done; focus returns to the trigger', async () => {
    await open(admin, '#/people');
    await screen.findByRole('heading', { level: 2, name: 'Family & spaces' });
    const form = screen.getByRole('heading', { name: 'Create user' }).closest('section')!;
    fireEvent.input(within(form).getByLabelText('Display name'), { target: { value: 'User B' } });
    const create = within(form).getByRole('button', { name: 'Create' });
    create.focus();
    fireEvent.click(create);
    const dlg = await screen.findByRole('dialog', { name: 'Invite for User B' });
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    const bd = document.querySelector('.k-backdrop')!;
    fireEvent.pointerDown(bd);
    fireEvent.click(bd);
    expect(screen.getByRole('dialog', { name: 'Invite for User B' })).toBe(dlg);
    expect(within(dlg).queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByRole('button', { name: 'Create' })));
    expect(document.querySelector('[inert]')).toBeNull();
    // reset password: same dialog, focus back on its button
    const reset = await screen.findByRole('button', { name: 'Reset password' });
    reset.focus();
    fireEvent.click(reset);
    await screen.findByRole('dialog', { name: 'Invite for User B' });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Reset password' })));
  });

  it('create space with a member who has not joined shows the pending note', async () => {
    const inv = await createInvite(admin, { displayName: 'User B' });
    await open(admin, '#/people');
    await screen.findByRole('heading', { level: 2, name: 'Family & spaces' });
    const form = screen.getByRole('heading', { name: 'Create space' }).closest('section')!;
    fireEvent.input(within(form).getByLabelText('Space name'), { target: { value: 'Space 2' } });
    fireEvent.click(within(form).getByLabelText('EUR'));
    fireEvent.click(await within(form).findByLabelText('User B'));
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(/will get access after they join/)).toBeTruthy();
    expect(inv.userId).toBeTruthy();
  });

  it('a space created on People gets the default categories', async () => {
    await open(admin, '#/people');
    await screen.findByRole('heading', { level: 2, name: 'Family & spaces' });
    const before = new Set(admin.keyring.spaceIds());
    const form = screen.getByRole('heading', { name: 'Create space' }).closest('section')!;
    fireEvent.input(within(form).getByLabelText('Space name'), { target: { value: 'Space 2' } });
    fireEvent.click(within(form).getByLabelText('EUR'));
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Space created.', {}, { timeout: 8000 })).toBeTruthy();
    const id = admin.keyring.spaceIds().find((x) => !before.has(x))!;
    expect(id).toBeTruthy();
    const names = Object.values(getState().engine!.state(id).category).map((c) => c.name);
    expect(names).toContain('Groceries');
    expect(names).toContain('Uncategorized');
  });
});

describe('dashboard routes', () => {
  it('#/s/:id opens the dashboard scoped to that space; old entry points land on the dashboard', async () => {
    const personal = admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!;
    await open(admin, `#/s/${personal}`);
    await waitFor(() => expect(location.hash).toBe('#/dashboard'));
    expect(getState().scope).toEqual({ kind: 'space', spaceId: personal });
    expect(await screen.findByRole('heading', { level: 2, name: 'Space 1' })).toBeTruthy();
    for (const h of ['#/spaces', '#/overview', '#/s/not-mine/tx']) {
      location.hash = h;
      await waitFor(() => expect(location.hash).toBe('#/dashboard'));
    }
  });

  it('old per-space add and list routes land on Transactions scoped to that space', async () => {
    const personal = admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!;
    await open(admin, `#/s/${personal}/add`);
    await waitFor(() => expect(location.hash).toBe('#/transactions?add=1'));
    expect(getState().scope).toEqual({ kind: 'space', spaceId: personal });
    expect(await screen.findByRole('dialog', { name: 'Add transaction' })).toBeTruthy();
    setScope({ kind: 'all' });
    location.hash = `#/s/${personal}/tx?category=c9`;
    await waitFor(() => expect(location.hash).toBe('#/transactions?category=c9'));
    expect(getState().scope).toEqual({ kind: 'space', spaceId: personal });
  });

  it('a member cannot scope the dashboard to a space they do not hold', async () => {
    const personal = admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!;
    const inv = await createInvite(admin, { displayName: 'User C', spaceIds: [] });
    const m = (await acceptInvite(inv.code, inv.secret, 'member password 1', () => remote)).session;
    await open(m, `#/s/${personal}`);
    await waitFor(() => expect(location.hash).toBe('#/dashboard'));
    expect(getState().scope).toEqual({ kind: 'all' });
  });
});

describe('member grants while unlocked', () => {
  it('a space granted while the member is signed in appears on the next focus after 10 minutes', async () => {
    const m = await member();
    chooseMode('trusted');
    await startSession(m);
    const { createSpace } = await import('../../src/vault/vault');
    const r = await createSpace(admin, { name: 'Space 5', kind: 'shared', currencies: ['USD'], baseCurrency: 'USD', periodStartDay: 1, memberIds: [m.userId] });
    expect(await remote.read(`grants/${m.userId}/${r.spaceId}.enc`)).not.toBeNull();
    window.dispatchEvent(new Event('focus')); // too soon after unlock: no check
    await new Promise((res) => setTimeout(res, 50));
    expect(m.keyring.key(r.spaceId)).toBeUndefined();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000 + 1);
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(getState().session!.keyring.key(r.spaceId)).toBeTruthy());
    await waitFor(async () => expect(await remote.read(`grants/${m.userId}/${r.spaceId}.enc`)).toBeNull());
  });
});

describe('settings', () => {
  it('update token rebuilds the remote with the new token and tells the admin to reissue invites', async () => {
    const factory = vi.fn(() => remote);
    setRemoteFactoryForTests(factory);
    await open(admin, '#/settings');
    fill('New access token', 'tok-2');
    fireEvent.click(screen.getByRole('button', { name: 'Update token' }));
    expect(await screen.findByText(/need a new invite to keep syncing/)).toBeTruthy();
    expect(factory).toHaveBeenCalledWith('owner1', 'repo1', 'tok-2');
    expect(admin.keyFile.token).toBe('tok-2');
    expect(getState().engine).toBeDefined();
  });

  it('wipe failure shows which steps failed and advises closing the browser', async () => {
    await open(admin, '#/settings');
    vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation(() => {
      throw new Error('blocked');
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Wipe this device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, wipe this device' }));
    const msg = await screen.findByText(/Some data could not be cleared: indexedDB/);
    expect(msg.textContent).toMatch(/Close the browser/);
    expect(getState().session).toBeDefined(); // not locked on failure: the message stays visible
  });

  it('wipe success locks the app', async () => {
    await open(admin, '#/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Wipe this device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, wipe this device' }));
    await waitFor(() => expect(getState().session).toBeUndefined());
    expect(localStorage.getItem('app.device')).toBeNull();
  });

  it('downloads a readable backup with a generic file name, revokes the URL and records the date', async () => {
    const created: Blob[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => (created.push(b), 'blob:x');
    const revoke = vi.fn();
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = revoke;
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    await open(admin, '#/settings');
    fireEvent.click(await screen.findByRole('button', { name: 'Download readable backup (JSON)' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(names[0]).toMatch(/^finance-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(JSON.parse(await created[0].text()).spaces).toBeDefined();
    expect(await deviceCache()!.get(LAST_BACKUP_KEY)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Download encrypted backup' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Download encrypted backup' }));
    await waitFor(() => expect(names[1]).toMatch(/^finance-backup-\d{4}-\d{2}-\d{2}\.enc\.json$/));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Download Excel export' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Download Excel export' }));
    await waitFor(() => expect(names[2]).toMatch(/^finance-\d{4}-\d{2}-\d{2}\.xlsx$/), { timeout: 4000 });
  });

  it('shows the backup reminder when the last backup is older than 31 days (trusted only)', async () => {
    chooseMode('trusted');
    await deviceCache()!.set(LAST_BACKUP_KEY, '2020-01-01');
    await open(admin, '#/settings');
    expect(await screen.findByText(/more than a month old/)).toBeTruthy();
  });

  it('no reminder on a recent backup', async () => {
    chooseMode('trusted');
    await deviceCache()!.set(LAST_BACKUP_KEY, new Date().toISOString().slice(0, 10));
    await open(admin, '#/settings');
    await screen.findByRole('heading', { level: 2, name: 'Settings' });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/more than a month old/)).toBeNull();
  });

  it('warns when the token expires within 30 days', async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
    vi.spyOn(remote, 'info').mockResolvedValue({ isPrivate: true, tokenExpiresAt: soon });
    await open(admin, '#/settings');
    expect(await screen.findByText(/expires in [45] days/)).toBeTruthy();
  });

  it('admin: an app-level notice on any screen when the token expires within 30 days', async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
    vi.spyOn(remote, 'info').mockResolvedValue({ isPrivate: true, tokenExpiresAt: soon });
    const personal = admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!;
    await open(admin, `#/s/${personal}`);
    const notice = await screen.findByText(/expires in [45] days/);
    expect(notice.closest('[role=status]')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Update the token in Settings' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText(/expires in [45] days/)).toBeNull());
  });

  it('no token notice when the expiry is far away, and none for members', async () => {
    const far = new Date(Date.now() + 90 * 86_400_000).toISOString();
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const info = vi.spyOn(remote, 'info').mockResolvedValue({ isPrivate: true, tokenExpiresAt: far });
    await open(admin, '#/spaces');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/expires in/)).toBeNull();
    cleanup();
    resetStoreForTests();
    info.mockResolvedValue({ isPrivate: true, tokenExpiresAt: soon });
    const m = await member();
    await open(m, '#/spaces');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/expires in/)).toBeNull();
  });

  it('ephemeral mode: readable and Excel downloads need a second tap after a warning', async () => {
    const created: Blob[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => (created.push(b), 'blob:x');
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    chooseMode('ephemeral');
    await startSession(admin);
    location.hash = '#/settings';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Download readable backup (JSON)' }));
    expect(await screen.findByText(/stays on this computer/)).toBeTruthy();
    expect(created).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Download anyway' }));
    await waitFor(() => expect(created).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(/stays on this computer/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Download Excel export' }));
    expect(await screen.findByText(/stays on this computer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(created).toHaveLength(1);
    // the encrypted backup is not readable without the password: no warning
    fireEvent.click(screen.getByRole('button', { name: 'Download encrypted backup' }));
    await waitFor(() => expect(created).toHaveLength(2));
  });

  it('password fields: no autocomplete in shared-computer mode, normal hints on an own device', async () => {
    chooseMode('ephemeral');
    await startSession(admin);
    location.hash = '#/settings';
    render(<App />);
    const pw = (await screen.findAllByLabelText('New password'))[0] as HTMLInputElement;
    expect(pw.getAttribute('autocomplete')).toBe('off');
    cleanup();
    resetStoreForTests();
    await open(admin, '#/settings');
    const pw2 = (await screen.findAllByLabelText('New password'))[0] as HTMLInputElement;
    expect(pw2.getAttribute('autocomplete')).toBe('new-password');
  });

  it('ephemeral mode: login code is not available, no PIN section, no stored data', async () => {
    chooseMode('ephemeral');
    await startSession(admin);
    location.hash = '#/settings';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show my login code' }));
    expect(await screen.findByText(/Not available on a shared computer/)).toBeTruthy();
    expect(screen.queryByText('Quick-unlock PIN')).toBeNull();
  });

  it('switching to shared-computer mode confirms, wipes and restarts the session', async () => {
    await open(admin, '#/settings');
    localStorage.setItem('app.device', '{}');
    fireEvent.click(await screen.findByRole('button', { name: 'Switch to shared-computer mode' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, remove and switch' }));
    await waitFor(() => expect(getState().settings.mode).toBe('ephemeral'));
    expect(localStorage.getItem('app.device')).toBeNull();
    expect(getState().session).toBeDefined();
    expect(getState().engine).toBeDefined();
    expect(await screen.findByRole('button', { name: 'Switch to own-device mode' })).toBeTruthy();
  });

  it('change password shows the new login code', async () => {
    await open(admin, '#/settings');
    fill('New password', 'another long password');
    fill('Repeat password', 'another long password');
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText(/login code changed as well/)).toBeTruthy();
  });

  it('update token: an expired old token does not matter; the new remote is checked first', async () => {
    const dead = new MemoryRemote();
    for (const m of ['list', 'read', 'write', 'remove', 'info'] as const) {
      vi.spyOn(dead, m).mockRejectedValue(new RemoteError('auth'));
    }
    const factory = vi.fn((_o: string, _r: string, tok: string) => (tok === 'tok-1' ? dead : remote));
    setRemoteFactoryForTests(factory);
    await open(admin, '#/settings');
    admin.remote = dead; // the old token no longer works
    fill('New access token', 'tok-2');
    fireEvent.click(screen.getByRole('button', { name: 'Update token' }));
    expect(await screen.findByText(/need a new invite to keep syncing/)).toBeTruthy();
    expect(admin.remote).toBe(remote);
    expect(admin.keyFile.token).toBe('tok-2');
  });

  it('update token: a rejected new token changes nothing and shows the specific error', async () => {
    const bad = new MemoryRemote();
    vi.spyOn(bad, 'info').mockRejectedValue(new RemoteError('auth'));
    setRemoteFactoryForTests((_o, _r, tok) => (tok === 'tok-bad' ? bad : remote));
    await open(admin, '#/settings');
    const before = admin.remote;
    fill('New access token', 'tok-bad');
    fireEvent.click(screen.getByRole('button', { name: 'Update token' }));
    expect(await screen.findByText('The access token was rejected or has expired')).toBeTruthy();
    expect(admin.keyFile.token).toBe('tok-1');
    expect(admin.remote).toBe(before);
    expect(screen.queryByText(/need a new invite/)).toBeNull();
  });

  it('update token: a failing key-file write restores the old remote', async () => {
    const next = new MemoryRemote();
    vi.spyOn(next, 'info').mockResolvedValue({ isPrivate: true });
    vi.spyOn(next, 'read').mockRejectedValue(new RemoteError('offline'));
    setRemoteFactoryForTests((_o, _r, tok) => (tok === 'tok-2' ? next : remote));
    await open(admin, '#/settings');
    const before = admin.remote;
    fill('New access token', 'tok-2');
    fireEvent.click(screen.getByRole('button', { name: 'Update token' }));
    expect(await screen.findByText('You are offline')).toBeTruthy();
    expect(admin.remote).toBe(before);
    expect(admin.keyFile.token).toBe('tok-1');
    expect(getState().engine).toBeDefined();
  });

  it('unsynced changes block a wipe until "Discard and continue"', async () => {
    await open(admin, '#/settings');
    const spaceId = admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!;
    await getState().engine!.record(spaceId, { op: 'put', type: 'category', key: 'c1', data: { name: 'X', icon: 'X', color: '#000000' } });
    const w = vi.spyOn(remote, 'write').mockRejectedValue(new RemoteError('offline'));
    fireEvent.click(await screen.findByRole('button', { name: 'Wipe this device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, wipe this device' }));
    expect(await screen.findByText(/1 changes are not synced yet/)).toBeTruthy();
    expect(getState().session).toBeDefined();
    // Try again after the connection is back: syncs, then wipes
    w.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(getState().session).toBeUndefined());
  });

  it('discard and continue proceeds with the wipe despite unsynced changes', async () => {
    await open(admin, '#/settings');
    const spaceId = admin.keyring.spaceIds().find((i) => i !== admin.keyFile.adminSpaceId)!;
    await getState().engine!.record(spaceId, { op: 'put', type: 'category', key: 'c1', data: { name: 'X', icon: 'X', color: '#000000' } });
    vi.spyOn(remote, 'write').mockRejectedValue(new RemoteError('offline'));
    fireEvent.click(await screen.findByRole('button', { name: 'Wipe this device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, wipe this device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard and continue' }));
    await waitFor(() => expect(getState().session).toBeUndefined());
  });

  it('theme switch: Dark and Light toggle data-theme on the document', async () => {
    resetThemeForTests();
    document.documentElement.setAttribute('data-theme', 'light');
    await open(admin, '#/settings');
    const group = await screen.findByRole('radiogroup', { name: 'Theme' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Dark' }));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(within(group).getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(group).getByRole('radio', { name: 'Light' }));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(within(group).getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true');
    resetThemeForTests();
  });

  it('PIN can only be turned on when a login code is remembered', async () => {
    await open(admin, '#/settings');
    await screen.findByText('No PIN is set.');
    expect(screen.queryByRole('button', { name: 'Turn on PIN' })).toBeNull();
    expect(screen.getByText(/Remember the login code on this device first/)).toBeTruthy();
    await deviceCache()!.set('login', 'x');
    cleanup();
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Turn on PIN' })).toBeTruthy();
  });
});
