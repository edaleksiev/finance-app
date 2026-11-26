import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { t, type MsgKey } from '../../i18n';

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
        <textarea rows={3} value={p.value} autoComplete="off" spellcheck={false} onInput={(e) => p.onInput(e.currentTarget.value)} />
      ) : (
        <input
          type={(p.type ?? 'text') as 'text'}
          value={p.value}
          inputMode={p.inputMode}
          autoComplete={p.autoComplete ?? 'off'}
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

export function Card(p: { title: string; children: ComponentChildren }) {
  return (
    <main class="card">
      <h1>{p.title}</h1>
      {p.children}
    </main>
  );
}

export function CopyBox({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div class="copybox">
      <textarea readOnly rows={4} value={text} onFocus={(e) => e.currentTarget.select()} />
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
