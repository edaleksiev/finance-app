import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';

type BtnAttrs = ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ variant = 'primary', class: cls, children, ...rest }: { variant?: 'primary' | 'outline' | 'ghost'; children?: ComponentChildren } & Omit<BtnAttrs, 'children'>) {
  return (
    <button type="button" {...rest} class={`k-btn ${variant}${cls ? ' ' + cls : ''}`}>
      {children}
    </button>
  );
}
