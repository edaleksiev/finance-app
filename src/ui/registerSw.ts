import { loadDeviceSettings } from '../storage/deviceSettings';

/** Registers the service worker only on trusted (own) devices; ephemeral mode never does. */
export function registerServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (loadDeviceSettings()?.mode !== 'trusted') return;
  navigator.serviceWorker.register('./sw.js').catch(() => {
    /* offline support is optional */
  });
}
