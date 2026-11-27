// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { Icon, ICON_NAMES } from '../../src/ui/icons';
import { StatCard } from '../../src/ui/kit/StatCard';
import { Modal } from '../../src/ui/kit/Modal';
import { Sheet } from '../../src/ui/kit/Sheet';
import { Card } from '../../src/ui/kit/Card';
import { Button } from '../../src/ui/kit/Button';
import { Badge } from '../../src/ui/kit/Badge';
import { Empty } from '../../src/ui/kit/Empty';
import { Table } from '../../src/ui/kit/Table';

afterEach(() => {
  cleanup();
  document.body.style.overflow = '';
});

describe('icons', () => {
  it('has the full name list', () => {
    expect(ICON_NAMES.length).toBe(25);
  });
  for (const name of ICON_NAMES) {
    it(`renders ${name}`, () => {
      const { container } = render(<Icon name={name} />);
      const svg = container.querySelector('svg')!;
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
    });
  }
  it('title makes it an img', () => {
    const { container } = render(<Icon name="plus" title="Add" />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-hidden')).toBeNull();
    expect(container.querySelector('title')!.textContent).toBe('Add');
  });
});

describe('StatCard', () => {
  it('renders label, value, hint and tone class', () => {
    const { container } = render(<StatCard label="Income" value="1,000" hint="vs last" tone="green" icon="income" />);
    expect(screen.getByText('Income')).toBeTruthy();
    expect(screen.getByText('1,000')).toBeTruthy();
    expect(screen.getByText('vs last')).toBeTruthy();
    expect(container.querySelector('.k-stat.tone-green')).toBeTruthy();
  });
});

describe('Modal', () => {
  it('renders nothing when closed', () => {
    render(<Modal open={false} title="T" onClose={() => {}}>x</Modal>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('Esc closes, focus moves inside, restores, scroll lock', () => {
    const onClose = vi.fn();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { rerender } = render(
      <Modal open title="Title" onClose={onClose}>
        <input aria-label="first" />
      </Modal>,
    );
    const dlg = screen.getByRole('dialog');
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(dlg.contains(document.activeElement)).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<Modal open={false} title="Title" onClose={onClose}>x</Modal>);
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe('');
    opener.remove();
  });
  it('backdrop click closes, content click does not', () => {
    const onClose = vi.fn();
    const { container } = render(<Modal open title="T" onClose={onClose}><p>body</p></Modal>);
    fireEvent.click(screen.getByText('body'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(container.querySelector('.k-backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('Tab wraps within the dialog', () => {
    render(<Modal open title="T" onClose={() => {}}><button>a</button><button>b</button></Modal>);
    const dlg = screen.getByRole('dialog');
    const focusables = dlg.querySelectorAll<HTMLElement>('button');
    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(dlg.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(focusables[0]);
  });
});

describe('Sheet', () => {
  it('has role dialog and Esc closes', () => {
    const onClose = vi.fn();
    const { container } = render(<Sheet open title="S" onClose={onClose}><button>x</button></Sheet>);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(container.querySelector('.k-sheet')).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('small parts', () => {
  it('Card, Button, Badge, Empty', () => {
    const { container } = render(
      <div>
        <Card title="CT" subtitle="sub" action={<span>act</span>}>inner</Card>
        <Button variant="outline">Go</Button>
        <Badge tone="green">ok</Badge>
        <Empty icon="search" text="Nothing" />
      </div>,
    );
    expect(screen.getByText('CT')).toBeTruthy();
    expect(screen.getByText('act')).toBeTruthy();
    expect(container.querySelector('button.k-btn.outline')).toBeTruthy();
    expect(screen.getByText('ok')).toBeTruthy();
    expect(screen.getByText('Nothing')).toBeTruthy();
  });
  it('Table renders rows and empty text', () => {
    const cols = [{ key: 'n', header: 'Name' }, { key: 'v', header: 'Val', align: 'right' as const }];
    const { rerender } = render(<Table columns={cols} rows={[{ n: 'A', v: '1' }]} empty="none" />);
    expect(screen.getByText('A')).toBeTruthy();
    rerender(<Table columns={cols} rows={[]} empty="none" />);
    expect(screen.getByText('none')).toBeTruthy();
  });
});
