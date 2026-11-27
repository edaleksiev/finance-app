import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { t, type MsgKey } from '../../i18n';
import { AUTO_LOCK_MS, getState } from '../store';

export function Field(p: {
  label: string;
  value: string;
  onInput: (v: string) => void;
  type?: 'text' | 'password';
  hint?: string;
  multiline?: boolean;
  inputMode?: 'numeric' | 'text';
  autoComplete?: string;
}) {
  return (
    <div class="field">
      <label>
        <span>{p.label}</span>
      {p.multiline ? (
        <textarea rows={3} value={p.value} autoComplete="off" spellcheck={false} autocapitalize="none" autocorrect="off" onInput={(e) => p.onInput(e.currentTarget.value)} />
      ) : (
        <input
          type={(p.type ?? 'text') as 'text'}
          value={p.value}
          inputMode={p.inputMode}
          // shared-computer mode: never offer to save or fill passwords in this browser
          autoComplete={p.type === 'password' && getState().settings.mode === 'ephemeral' ? 'off' : p.autoComplete ?? 'off'}
          spellcheck={false}
          autoCapitalize="off"
          onInput={(e) => p.onInput(e.currentTarget.value)}
        />
      )}
      </label>
      {p.hint ? <small>{p.hint}</small> : null}
    </div>
  );
}

export function ErrorLine({ k }: { k?: MsgKey | '' }) {
  return k ? (
    <p class="error" role="alert">
      {t(k)}
    </p>
  ) : null;
}

/**
 * Auth layout (lock, setup, join, device choice, recovery): no app shell, one centred card on the brand
 * background with the app logo. `steps` shows a progress indicator (setup).
 */
export function Card(p: { title: string; children: ComponentChildren; steps?: { n: number; total: number } }) {
  return (
    <main class="auth">
      <div class="auth-card">
        <div class="auth-brand">
          <span class="brand-mark" aria-hidden="true">
            {t('app.name').slice(0, 1)}
          </span>
          <span class="brand-name">{t('app.name')}</span>
        </div>
        {p.steps ? (
          <div class="auth-steps-wrap">
            <ol class="auth-steps" aria-label={t('setup.step', { n: p.steps.n, total: p.steps.total })}>
              {Array.from({ length: p.steps.total }, (_, i) => (
                <li key={i} class={i + 1 < p.steps!.n ? 'done' : i + 1 === p.steps!.n ? 'on' : undefined} aria-current={i + 1 === p.steps!.n ? 'step' : undefined}>
                  <span class="sr-only">{i + 1}</span>
                </li>
              ))}
            </ol>
            <p class="auth-step-label" aria-hidden="true">{t('setup.step', { n: p.steps.n, total: p.steps.total })}</p>
          </div>
        ) : null}
        <h1>{p.title}</h1>
        {p.children}
      </div>
    </main>
  );
}

export function CopyBox({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const ephemeral = getState().settings.mode === 'ephemeral';
  return (
    <div class="copybox">
      <textarea readOnly rows={4} value={text} onFocus={(e) => e.currentTarget.select()} />
      {ephemeral ? (
        <p class="note">{t('common.writeDown')}</p>
      ) : (
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setDone(true);
          } catch {
            /* clipboard unavailable: the text can still be selected manually */
          }
        }}
      >
        {done ? t('common.copied') : t('common.copy')}
      </button>
      )}
    </div>
  );
}

export function LangSwitch({ lang, onChange }: { lang: 'en' | 'tr'; onChange: (l: 'en' | 'tr') => void }) {
  return (
    <label class="langswitch">
      <span>{t('common.language')}</span>
      <select value={lang} onChange={(e) => onChange(e.currentTarget.value as 'en' | 'tr')}>
        <option value="en">{t('lang.en')}</option>
        <option value="tr">{t('lang.tr')}</option>
      </select>
    </label>
  );
}

/** Password + confirm validation; returns an error key or null. */
export function checkPasswords(pw: string, again: string): MsgKey | null {
  if (pw.length < 10) return 'err.passwordShort';
  if (pw !== again) return 'err.passwordMismatch';
  return null;
}

/** While `active`, calls `onExpire` after 10 minutes without pointer/key/touch activity. */
export function useIdleExpiry(active: boolean, onExpire: () => void): void {
  useEffect(() => {
    if (!active) return;
    let timer = setTimeout(onExpire, AUTO_LOCK_MS);
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(onExpire, AUTO_LOCK_MS);
    };
    const evs = ['pointerdown', 'keydown', 'touchstart'] as const;
    for (const e of evs) window.addEventListener(e, bump, { passive: true, capture: true });
    return () => {
      clearTimeout(timer);
      for (const e of evs) window.removeEventListener(e, bump, { capture: true });
    };
  }, [active]);
}
