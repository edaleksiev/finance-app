import type { ComponentChildren } from 'preact';
import { Overlay } from './Overlay';

export function Sheet(p: { open: boolean; title: string; onClose: () => void; class?: string; children?: ComponentChildren }) {
  return <Overlay {...p} kind="sheet" />;
}
