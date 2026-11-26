import { describe, it, expect, vi, afterEach } from 'vitest';
import { registerServiceWorker } from '../../src/ui/registerSw';
import { chooseMode, switchDeviceMode, resetStoreForTests } from '../../src/ui/store';

const settings = (mode: string) =>
  JSON.stringify({ mode, lang: 'en', deviceId: 'd1', numberFormat: { decimal: '.', group: ',' } });

function env(stored: string | null, withSw = true) {
  const register = vi.fn(() => Promise.resolve({}));
  vi.stubGlobal('localStorage', { getItem: () => stored });
  vi.stubGlobal('navigator', withSw ? { serviceWorker: { register } } : {});
  return register;
}

afterEach(() => vi.unstubAllGlobals());

describe('registerServiceWorker', () => {
  it('does not register in ephemeral mode', () => {
    const register = env(settings('ephemeral'));
    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });

  it('does not register without device settings', () => {
    const register = env(null);
    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });

  it('registers ./sw.js once in trusted mode', () => {
    const register = env(settings('trusted'));
    registerServiceWorker();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('./sw.js');
  });

  it('does nothing when service workers are unsupported', () => {
    env(settings('trusted'), false);
    expect(() => registerServiceWorker()).not.toThrow();
  });
});

describe('registration right after choosing the device mode', () => {
  function statefulEnv() {
    const data = new Map<string, string>();
    const register = vi.fn(() => Promise.resolve({}));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    return register;
  }

  it('chooseMode(trusted) registers without a reload; ephemeral does not', () => {
    const register = statefulEnv();
    resetStoreForTests();
    chooseMode('ephemeral');
    expect(register).not.toHaveBeenCalled();
    chooseMode('trusted');
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('./sw.js');
  });

  it('switchDeviceMode(trusted) registers', async () => {
    const register = statefulEnv();
    resetStoreForTests();
    await switchDeviceMode('trusted');
    expect(register).toHaveBeenCalledWith('./sw.js');
  });
});
