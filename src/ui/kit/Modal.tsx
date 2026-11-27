import type { ComponentChildren } from 'preact';
import { Overlay } from './Overlay';

export function Modal(p: { open: boolean; title: string; onClose: () => void; children?: ComponentChildren }) {
  return <Overlay {...p} kind="modal" />;
}
