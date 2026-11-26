// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { App } from '../../src/ui/App';
import { chooseMode, deviceCache, getState, resetStoreForTests, startSession } from '../../src/ui/store';
import { setRemoteFactoryForTests } from '../../src/ui/remoteFactory';
import { LAST_BACKUP_KEY } from '../../src/ui/components/BackupReminder';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { acceptInvite, createInvite, createVault, setKdfIterationsForTests, type Session } from '../../src/vault/vault';
import { setLang } from '../../src/i18n';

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
    expect(await screen.findByRole('heading', { name: 'People' })).toBeTruthy();
    expect((await screen.findAllByText('User A')).length).toBeGreaterThan(0);
    cleanup();
    resetStoreForTests();
    const m = await member();
    await open(m, '#/people');
    await waitFor(() => expect(location.hash).not.toBe('#/people'));
    expect(screen.queryByRole('heading', { name: 'People' })).toBeNull();
    location.hash = '#/settings';
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByText('People and spaces')).toBeNull();
  });

  it('create user shows invite code and secret with the two-channel note', async () => {
    await open(admin, '#/people');
    await screen.findByRole('heading', { name: 'People' });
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

  it('create space with a member who has not joined shows the pending note', async () => {
    const inv = await createInvite(admin, { displayName: 'User B' });
    await open(admin, '#/people');
    await screen.findByRole('heading', { name: 'People' });
    const form = screen.getByRole('heading', { name: 'Create space' }).closest('section')!;
    fireEvent.input(within(form).getByLabelText('Space name'), { target: { value: 'Space 2' } });
    fireEvent.click(within(form).getByLabelText('EUR'));
    fireEvent.click(await within(form).findByLabelText('User B'));
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(/will get access after they join/)).toBeTruthy();
    expect(inv.userId).toBeTruthy();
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
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:x'));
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
    await screen.findByRole('heading', { name: 'Settings' });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/more than a month old/)).toBeNull();
  });

  it('warns when the token expires within 30 days', async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
    vi.spyOn(remote, 'info').mockResolvedValue({ isPrivate: true, tokenExpiresAt: soon });
    await open(admin, '#/settings');
    expect(await screen.findByText(/expires in [45] days/)).toBeTruthy();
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
});
