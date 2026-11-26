import { describe, it, expect, vi, afterEach } from 'vitest';
import { registerServiceWorker } from '../../src/ui/registerSw';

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
