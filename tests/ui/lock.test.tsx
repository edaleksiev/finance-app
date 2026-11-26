// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { App } from '../../src/ui/App';
import { getState, lock, resetStoreForTests, startSession } from '../../src/ui/store';
import { setRemoteFactoryForTests } from '../../src/ui/remoteFactory';
import { enablePin, hasPin, unlockWithPin } from '../../src/ui/pin';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { MemoryCache } from '../../src/storage/cache';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { createInvite, createVault, setKdfIterationsForTests } from '../../src/vault/vault';
import { setLang } from '../../src/i18n';

const PW = 'correct horse battery';
let remote: MemoryRemote;
let vault: Awaited<ReturnType<typeof createVault>>;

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
  vault = await createVault({
    remote, owner: 'owner1', repo: 'repo1', token: 'tok-1', adminName: 'User A', password: PW,
    firstSpace: { name: 'Space 1', currency: 'USD', periodStartDay: 26 },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const fill = (label: RegExp | string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

describe('lock', () => {
  it('auto-locks after 10 minutes without activity', async () => {
    location.hash = '#/s/abc';
    render(<App />);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    await startSession(vault.session);
    expect(getState().session).toBeDefined();
    // activity postpones the lock
    vi.advanceTimersByTime(9 * 60_000);
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(9 * 60_000);
    expect(getState().session).toBeDefined();
    vi.advanceTimersByTime(2 * 60_000);
    expect(getState().session).toBeUndefined();
    expect(getState().engine).toBeUndefined();
    expect(location.hash).toBe('#/lock');
    vi.useRealTimers();
    expect(await screen.findByRole('heading', { name: 'Unlock' })).toBeTruthy();
  });

  it('first visit asks for the device type; shared mode shows the no-trace note', async () => {
    render(<App />);
    expect(await screen.findByText('This is my own device')).toBeTruthy();
    fireEvent.click(screen.getByText('Shared or work computer (leave no trace)'));
    expect(await screen.findAllByText(/Nothing is stored on this device/)).not.toHaveLength(0);
    expect(localStorage.getItem('app.device')).toBeNull();
  });

  it('ephemeral unlock needs login code + password; wrong password shows a message', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('Shared or work computer (leave no trace)'));
    await screen.findByLabelText('Login code');
    fill('Login code', vault.loginCode);
    fill('Password', 'wrong password!');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Wrong password')).toBeTruthy();
    fill('Password', PW);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('Space 1', {}, { timeout: 5000 });
    expect(getState().session).toBeDefined();
    expect(localStorage.length).toBe(0);
  });

  it('trusted unlock remembers the login code', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('This is my own device'));
    await screen.findByLabelText('Login code');
    fill('Login code', vault.loginCode);
    fill('Password', PW);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('Space 1', {}, { timeout: 5000 });
    act(() => lock());
    // login code remembered: only the password is asked
    await screen.findByLabelText('Password');
    expect(screen.queryByLabelText('Login code')).toBeNull();
  });

  it('PIN: set at unlock, then quick unlock; wrong PINs count down', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('This is my own device'));
    await screen.findByLabelText('Login code');
    fill('Login code', vault.loginCode);
    fill('Password', PW);
    fill(/Quick-unlock PIN/, '12345');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('The PIN must be at least 6 digits.')).toBeTruthy();
    fill(/Quick-unlock PIN/, '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('Space 1', {}, { timeout: 5000 });
    act(() => lock());
    await screen.findByLabelText('PIN');
    fill('PIN', '000000');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with PIN' }));
    expect(await screen.findByText('Wrong PIN. 4 tries left.', {}, { timeout: 5000 })).toBeTruthy();
    fill('PIN', '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with PIN' }));
    await screen.findByText('Space 1', {}, { timeout: 5000 });
  });

  it('shows a generic message for unknown errors, never raw text', async () => {
    setRemoteFactoryForTests(() => {
      throw new Error('boom token=secret123');
    });
    render(<App />);
    fireEvent.click(screen.getByText('Shared or work computer (leave no trace)'));
    await screen.findByLabelText('Login code');
    fill('Login code', vault.loginCode);
    fill('Password', PW);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(document.body.textContent).not.toContain('secret123');
  });
});

describe('setup wizard', () => {
  it('creates a vault, records default categories, shows phrase and login code', async () => {
    const fresh = new MemoryRemote();
    setRemoteFactoryForTests(() => fresh);
    location.hash = '#/setup';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Next' })); // language
    await screen.findByLabelText('Repository owner');
    fill('Repository owner', 'owner1');
    fill('Repository name', 'repo1');
    fill('Access token', 'tok-1');
    fireEvent.click(screen.getByRole('button', { name: 'Check repository' }));
    await screen.findByText('The repository is private and reachable.');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Display name');
    fill('Display name', 'User A');
    fill('New password', 'short');
    fill('Repeat password', 'short');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('The password must be at least 10 characters')).toBeTruthy();
    fill('New password', PW);
    fill('Repeat password', PW);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Space name');
    fill('Space name', 'Space 1');
    expect((screen.getByLabelText('Period start day') as HTMLInputElement).value).toBe('26');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByText('Your recovery phrase', {}, { timeout: 8000 });
    const cont = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(cont.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I wrote it down'));
    await waitFor(() => expect(cont.disabled).toBe(false));
    fireEvent.click(cont);
    await screen.findByText('Your login code');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    const { engine, session } = getState();
    await engine!.syncOnce();
    const personal = Object.keys(session!.keyFile.spaces).find((id) => id !== session!.keyFile.adminSpaceId)!;
    expect(Object.keys(engine!.state(personal).category)).toHaveLength(15);
  });

  it('refuses a public repository', async () => {
    setRemoteFactoryForTests(() => new MemoryRemote({ isPrivate: false }));
    location.hash = '#/setup';
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Repository owner');
    fill('Repository owner', 'o');
    fill('Repository name', 'r');
    fill('Access token', 't');
    fireEvent.click(screen.getByRole('button', { name: 'Check repository' }));
    expect(await screen.findByText('The repository is public. Use a private repository.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('join', () => {
  it('accepts an invite and shows the login code', async () => {
    const inv = await createInvite(vault.session, { displayName: 'User B', spaceIds: [] });
    location.hash = '#/join';
    render(<App />);
    fill('Invite code', inv.code);
    fill('Secret', inv.secret.toLowerCase().replace('-', ' '));
    expect(await screen.findByText(`Reads as: ${inv.secret}`)).toBeTruthy();
    fill('New password', 'another password 1');
    fill('Repeat password', 'another password 1');
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await screen.findByText('Your login code', {}, { timeout: 8000 });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(getState().session?.displayName).toBe('User B'));
  });
});

describe('recovery', () => {
  it('forces a new password after unlocking with the recovery phrase', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('Shared or work computer (leave no trace)'));
    fireEvent.click(await screen.findByRole('button', { name: 'Use recovery phrase' }));
    await screen.findByLabelText('Recovery phrase');
    fill('Repository owner', 'owner1');
    fill('Repository name', 'repo1');
    fill('Access token', 'tok-1');
    fill('Recovery phrase', vault.recoveryPhrase);
    fireEvent.click(screen.getByRole('button', { name: 'Recover' }));
    await screen.findByRole('heading', { name: 'Set a new password' }, { timeout: 8000 });
    expect(getState().session).toBeUndefined();
    fill('New password', 'brand new password');
    fill('Repeat password', 'brand new password');
    fireEvent.click(screen.getByRole('button', { name: 'Save password' }));
    await screen.findByText('Your login code', {}, { timeout: 8000 });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(getState().session).toBeDefined());
  });
});

describe('pin', () => {
  it('unlocks with the right PIN and wipes after 5 wrong ones', async () => {
    const cache = new MemoryCache();
    await enablePin(cache, '123456', PW);
    expect(await hasPin(cache)).toBe(true);
    expect(await unlockWithPin(cache, '123456')).toBe(PW);
    for (let i = 0; i < 4; i++) await expect(unlockWithPin(cache, '000000')).rejects.toMatchObject({ left: 4 - i });
    await expect(unlockWithPin(cache, '000000')).rejects.toMatchObject({ left: 0 });
    expect(await hasPin(cache)).toBe(false);
    expect(await cache.keys('pin')).toEqual([]);
  });
  it('rejects PINs shorter than 6 digits', async () => {
    await expect(enablePin(new MemoryCache(), '12345', PW)).rejects.toThrow();
  });
});
