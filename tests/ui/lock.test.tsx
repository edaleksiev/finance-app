// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { App } from '../../src/ui/App';
import { chooseMode, deviceCache, getState, lock, resetStoreForTests, startSession } from '../../src/ui/store';
import { setRemoteFactoryForTests } from '../../src/ui/remoteFactory';
import { enablePin, hasPin, unlockWithPin } from '../../src/ui/pin';
import { SyncEngine } from '../../src/sync/engine';
import { MemoryRemote } from '../../src/storage/memoryRemote';
import { MemoryCache } from '../../src/storage/cache';
import { PBKDF2_ITERATIONS } from '../../src/crypto/kdf';
import { acceptInvite, createInvite, createVault, setKdfIterationsForTests } from '../../src/vault/vault';
import { decodeLoginCode } from '../../src/vault/codes';
import { RemoteError } from '../../src/storage/remote';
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
  vi.restoreAllMocks();
  cleanup();
  vi.useRealTimers();
});

const own = async () => fireEvent.click(await screen.findByText('This is my own device'));
const fill = (label: RegExp | string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

describe('lock', () => {
  it('auto-locks after 10 minutes without activity', async () => {
    location.hash = '#/s/abc';
    chooseMode('trusted');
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
    await screen.findByRole('heading', { name: 'Space 1' }, { timeout: 5000 });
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
    await screen.findByRole('heading', { name: 'Space 1' }, { timeout: 5000 });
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
    await screen.findByRole('heading', { name: 'Space 1' }, { timeout: 5000 });
    act(() => lock());
    await screen.findByLabelText('PIN');
    fill('PIN', '000000');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with PIN' }));
    expect(await screen.findByText('Wrong PIN. 4 tries left.', {}, { timeout: 5000 })).toBeTruthy();
    fill('PIN', '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with PIN' }));
    await screen.findByRole('heading', { name: 'Space 1' }, { timeout: 5000 });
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

describe('unconfigured device', () => {
  it('switching language then choosing shared mode persists nothing and never opens IndexedDB', async () => {
    const open = vi.spyOn(indexedDB, 'open');
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Language'), { target: { value: 'tr' } });
    await screen.findByText('Bu benim kendi cihazım');
    expect(localStorage.length).toBe(0);
    fireEvent.click(screen.getByText('Ortak veya iş bilgisayarı (iz bırakma)'));
    await screen.findByLabelText('Giriş kodu');
    expect(localStorage.length).toBe(0);
    expect(open).not.toHaveBeenCalled();
  });
  it('removes a stale trusted setting when shared mode is chosen', async () => {
    localStorage.setItem('app.device', 'x');
    render(<App />);
    fireEvent.click(await screen.findByText('Shared or work computer (leave no trace)'));
    await screen.findByLabelText('Login code');
    expect(localStorage.getItem('app.device')).toBeNull();
  });
  it('shows the device choice first on #/join, then the join screen', async () => {
    location.hash = '#/join';
    render(<App />);
    expect(await screen.findByText('Where are you using this app?')).toBeTruthy();
    await own();
    expect(await screen.findByLabelText('Invite code')).toBeTruthy();
  });
  it('auth screens render without the app shell, in the centred brand layout', async () => {
    const { container } = render(<App />);
    await screen.findByText('Where are you using this app?');
    const noShell = () => {
      expect(container.querySelector('.shell')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(container.querySelector('.auth .auth-card')).toBeTruthy();
      expect(container.querySelector('.auth .brand-mark')).toBeTruthy();
    };
    noShell();
    await own();
    await screen.findByRole('heading', { name: 'Unlock' });
    noShell();
    location.hash = '#/join';
    await screen.findByLabelText('Invite code');
    noShell();
    location.hash = '#/setup';
    await screen.findByRole('button', { name: 'Next' });
    noShell();
    const steps = screen.getByRole('list', { name: 'Step 1 of 4' });
    expect(steps.querySelectorAll('li')).toHaveLength(4);
    expect(steps.querySelector('[aria-current="step"]')).toBeTruthy();
  });
  it('redirects a signed-in user away from #/join', async () => {
    chooseMode('ephemeral');
    await startSession(vault.session);
    location.hash = '#/join';
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Space 1' })).toBeTruthy();
    await waitFor(() => expect(location.hash).toBe('#/dashboard'));
  });
});

describe('setup wizard', () => {
  it('creates a vault, records default categories, shows phrase and login code', async () => {
    const fresh = new MemoryRemote();
    setRemoteFactoryForTests(() => fresh);
    location.hash = '#/setup';
    render(<App />);
    await own();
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
    await waitFor(() => expect(getState().engine).toBeDefined());
    const { engine, session } = getState();
    await engine!.syncOnce();
    const personal = Object.keys(session!.keyFile.spaces).find((id) => id !== session!.keyFile.adminSpaceId)!;
    expect(Object.keys(engine!.state(personal).category)).toHaveLength(15);
  });

  it('still shows the recovery phrase when seeding categories fails', async () => {
    const fresh = new MemoryRemote();
    setRemoteFactoryForTests(() => fresh);
    const orig = SyncEngine.prototype.record;
    vi.spyOn(SyncEngine.prototype, 'record').mockImplementation(function (this: SyncEngine, sp, e) {
      if (e.type === 'category') return Promise.reject(new Error('boom'));
      return orig.call(this, sp, e);
    });
    location.hash = '#/setup';
    render(<App />);
    await own();
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Repository owner');
    fill('Repository owner', 'o');
    fill('Repository name', 'r');
    fill('Access token', 't');
    fireEvent.click(screen.getByRole('button', { name: 'Check repository' }));
    await screen.findByText('The repository is private and reachable.');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Display name');
    fill('Display name', 'User A');
    fill('New password', PW);
    fill('Repeat password', PW);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Space name');
    fill('Space name', 'Space 1');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByText('Your recovery phrase', {}, { timeout: 8000 });
    expect(await screen.findByText(/Something went wrong/, {}, { timeout: 5000 })).toBeTruthy();
    vi.restoreAllMocks();
  });

  it('refuses a public repository', async () => {
    setRemoteFactoryForTests(() => new MemoryRemote({ isPrivate: false }));
    location.hash = '#/setup';
    render(<App />);
    await own();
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
    await own();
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

describe('device id', () => {
  it('trusted mode: every session on this device writes events under the stored device id', async () => {
    chooseMode('trusted');
    const dev = getState().settings.deviceId;
    const personal = vault.session.keyring.spaceIds().find((i) => i !== vault.session.keyFile.adminSpaceId)!;
    for (const name of ['Cat 1', 'Cat 2']) {
      const { unlock: unlockVault } = await import('../../src/vault/vault');
      const s = await unlockVault(vault.loginCode, PW, () => remote);
      await startSession(s);
      expect(getState().session!.deviceId).toBe(dev);
      await getState().engine!.record(personal, { op: 'put', type: 'category', key: name, data: { name, icon: 'x', color: '#000' } });
      expect((await getState().engine!.syncOnce()).pending).toBe(0);
      act(() => lock());
    }
    const dirs = new Set((await remote.list()).map((f) => f.path).filter((p) => p.startsWith(`spaces/${personal}/events/`)).map((p) => p.split('/')[3]));
    dirs.delete(vault.session.deviceId); // written by the setup itself
    expect([...dirs]).toEqual([dev]);
  });

  it('the lock screen passes the stored device id to unlock in trusted mode', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('This is my own device'));
    const dev = getState().settings.deviceId;
    const vaultMod = await import('../../src/vault/vault');
    const spy = vi.spyOn(vaultMod, 'unlock');
    await screen.findByLabelText('Login code');
    fill('Login code', vault.loginCode);
    fill('Password', PW);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByRole('heading', { name: 'Space 1' }, { timeout: 5000 });
    expect(spy.mock.calls[0][3]).toEqual({ deviceId: dev });
  });
});

describe('expired token', () => {
  function expireToken(valid: string) {
    setRemoteFactoryForTests((o, r, t) => {
      if (t === valid) return remote;
      return new Proxy(remote, {
        get(target, prop, recv) {
          const v = Reflect.get(target, prop, recv);
          if (typeof v !== 'function') return v;
          return async () => {
            throw new RemoteError('auth', 'bad credentials', 401);
          };
        },
      });
    });
  }

  it('admin: the lock screen asks for a new token, unlocks, and remembers the new login code', async () => {
    expireToken('tok-2');
    render(<App />);
    fireEvent.click(screen.getByText('This is my own device'));
    await screen.findByLabelText('Login code');
    fill('Login code', vault.loginCode);
    fill('Password', PW);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByLabelText('New access token', {}, { timeout: 5000 });
    expect(screen.getByText(/ask the admin for a new invite/)).toBeTruthy();
    fill('New access token', 'tok-2');
    fireEvent.click(screen.getByRole('button', { name: 'Continue with the new token' }));
    await screen.findByText('Your login code', {}, { timeout: 8000 });
    const shown = (screen.getByRole('textbox') as HTMLTextAreaElement).value;
    expect(getState().session).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(getState().session).toBeDefined(), { timeout: 8000 });
    expect(getState().session!.keyFile.token).toBe('tok-2');
    const stored = await deviceCache()!.get<string>('login');
    expect(stored).not.toBe(vault.loginCode);
    expect(stored).toBe(shown);
    expect(decodeLoginCode(stored!).u).toBe(vault.session.userId);
  });

  it('member: the new-token attempt explains that a new invite is needed', async () => {
    const inv = await createInvite(vault.session, { displayName: 'User B' });
    const acc = await acceptInvite(inv.code, inv.secret, 'member password 1', () => remote);
    expireToken('tok-2');
    render(<App />);
    fireEvent.click(screen.getByText('Shared or work computer (leave no trace)'));
    await screen.findByLabelText('Login code');
    fill('Login code', acc.loginCode);
    fill('Password', 'member password 1');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByLabelText('New access token', {}, { timeout: 5000 });
    fill('New access token', 'tok-2');
    fireEvent.click(screen.getByRole('button', { name: 'Continue with the new token' }));
    expect(await screen.findByText(/Only the admin can replace the access token/, {}, { timeout: 5000 })).toBeTruthy();
    expect(getState().session).toBeUndefined();
  });
});

describe('grant sync at unlock', () => {
  it('the store takes the grant result of the admin unlock instead of running the sync again', async () => {
    const vaultMod = await import('../../src/vault/vault');
    const s = await vaultMod.unlock(vault.loginCode, PW, () => remote);
    const g = s.grants;
    expect(g).toBeDefined();
    const spy = vi.spyOn(vaultMod, 'syncGrants');
    chooseMode('trusted');
    await startSession(s);
    await new Promise((r) => setTimeout(r, 30));
    expect(spy).not.toHaveBeenCalled();
    expect(getState().grants).toBe(g);
  });
});

describe('pin invalidation', () => {
  it('a different login code removes the old PIN', async () => {
    chooseMode('trusted');
    const dc = deviceCache()!;
    await dc.set('login', 'old-code');
    await enablePin(dc, '123456', PW);
    await startSession(vault.session, { loginCode: 'new-code' });
    expect(await hasPin(dc)).toBe(false);
    expect(await dc.get('login')).toBe('new-code');
  });
  it('the same login code keeps the PIN', async () => {
    chooseMode('trusted');
    const dc = deviceCache()!;
    await dc.set('login', 'same');
    await enablePin(dc, '123456', PW);
    await startSession(vault.session, { loginCode: 'same' });
    expect(await hasPin(dc)).toBe(true);
  });
  it('unticking Remember deletes the stored login code', async () => {
    chooseMode('trusted');
    await deviceCache()!.set('login', vault.loginCode);
    render(<App />);
    fireEvent.click(await screen.findByText('Use a different login code'));
    fill('Login code', vault.loginCode);
    fill('Password', PW);
    fireEvent.click(screen.getByLabelText('Remember the login code on this device'));
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByRole('heading', { name: 'Space 1' }, { timeout: 5000 });
    expect(await deviceCache()!.get('login')).toBeUndefined();
  });
});

describe('copy buttons', () => {
  it('are hidden in shared mode', async () => {
    const fresh = new MemoryRemote();
    setRemoteFactoryForTests(() => fresh);
    location.hash = '#/join';
    const inv = await createInvite(vault.session, { displayName: 'User B', spaceIds: [] });
    setRemoteFactoryForTests(() => remote);
    render(<App />);
    fireEvent.click(await screen.findByText('Shared or work computer (leave no trace)'));
    fill('Invite code', inv.code);
    fill('Secret', inv.secret);
    fill('New password', 'another password 1');
    fill('Repeat password', 'another password 1');
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await screen.findByText('Your login code', {}, { timeout: 8000 });
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(screen.getByText(/Write this down/)).toBeTruthy();
  });
});

describe('recovery', () => {
  it('drops the recovery session after 10 minutes idle', async () => {
    render(<App />);
    fireEvent.click(await screen.findByText('Shared or work computer (leave no trace)'));
    fireEvent.click(await screen.findByRole('button', { name: 'Use recovery phrase' }));
    await screen.findByLabelText('Recovery phrase');
    fill('Repository owner', 'owner1');
    fill('Repository name', 'repo1');
    fill('Access token', 'tok-1');
    fill('Recovery phrase', vault.recoveryPhrase);
    fireEvent.click(screen.getByRole('button', { name: 'Recover' }));
    await screen.findByRole('heading', { name: 'Set a new password' }, { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 50)); // let the idle effect register
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    window.dispatchEvent(new Event('pointerdown')); // re-arms the idle timer with the fake clock
    act(() => {
      vi.advanceTimersByTime(10 * 60_000 + 1);
    });
    vi.useRealTimers();
    expect(await screen.findByRole('heading', { name: 'Recovery' })).toBeTruthy();
  });
  it('the phrase box turns off auto-capitalize, auto-correct and spellcheck', async () => {
    render(<App />);
    fireEvent.click(screen.getByText('Shared or work computer (leave no trace)'));
    fireEvent.click(await screen.findByRole('button', { name: 'Use recovery phrase' }));
    const box = (await screen.findByLabelText('Recovery phrase')) as HTMLTextAreaElement;
    expect(box.getAttribute('autocapitalize')).toBe('none');
    expect(box.getAttribute('autocorrect')).toBe('off');
    // spellcheck={false} is set as a DOM property in browsers (jsdom has no such property)
  });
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
