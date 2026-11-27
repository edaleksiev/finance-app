import type { ComponentChildren } from 'preact';
import { Overlay } from './Overlay';

export function Modal(p: { open: boolean; title: string; onClose: () => void; class?: string; children?: ComponentChildren }) {
  return <Overlay {...p} kind="modal" />;
}
