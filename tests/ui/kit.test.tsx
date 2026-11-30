// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { Icon, ICON_NAMES } from '../../src/ui/icons';
import { StatCard } from '../../src/ui/kit/StatCard';
import { Modal } from '../../src/ui/kit/Modal';
import { Sheet } from '../../src/ui/kit/Sheet';
import { Card } from '../../src/ui/kit/Card';
import { Button } from '../../src/ui/kit/Button';
import { Badge } from '../../src/ui/kit/Badge';
import { Empty } from '../../src/ui/kit/Empty';
import { Table } from '../../src/ui/kit/Table';
import { readFileSync } from 'node:fs';

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function vars(block: RegExp): Record<string, string> {
  const css = readFileSync('src/ui/styles/tokens.css', 'utf8');
  const m = css.match(block)![1];
  return Object.fromEntries([...m.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((r) => [r[1], r[2]]));
}
function mix(fg: string, bg: string, pct: number): string {
  const h = (i: number) => Math.round(parseInt(fg.slice(i, i + 2), 16) * pct + parseInt(bg.slice(i, i + 2), 16) * (1 - pct)).toString(16).padStart(2, '0');
  return '#' + h(1) + h(3) + h(5);
}


afterEach(() => {
  cleanup();
  document.body.style.overflow = '';
});

describe('icons', () => {
  it('has the full name list', () => {
    expect(ICON_NAMES.length).toBe(28);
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
    const bd = container.querySelector('.k-backdrop')!;
    fireEvent.pointerDown(bd);
    fireEvent.click(bd);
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

describe('Sheet and the on-screen keyboard', () => {
  it('follows window.visualViewport while open and stops listening when closed', () => {
    const vv = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    const add = vi.spyOn(vv, 'addEventListener');
    const remove = vi.spyOn(vv, 'removeEventListener');
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
    try {
      const { container, rerender } = render(<Sheet open title="S" onClose={() => {}}><button>x</button></Sheet>);
      const bd = container.querySelector<HTMLElement>('.k-backdrop')!;
      expect(bd.style.getPropertyValue('--vv-h')).toBe('844px');
      expect(bd.style.getPropertyValue('--vv-bottom')).toBe('0px');
      vv.height = 500; // keyboard up
      vv.dispatchEvent(new Event('resize'));
      expect(bd.style.getPropertyValue('--vv-h')).toBe('500px');
      expect(bd.style.getPropertyValue('--vv-bottom')).toBe('344px');
      vv.offsetTop = 40; // page scrolled under the keyboard
      vv.dispatchEvent(new Event('scroll'));
      expect(bd.style.getPropertyValue('--vv-bottom')).toBe('304px');
      expect(add.mock.calls.map((c) => c[0]).sort()).toEqual(['resize', 'scroll']);
      rerender(<Sheet open={false} title="S" onClose={() => {}}><button>x</button></Sheet>);
      expect(remove.mock.calls.map((c) => c[0]).sort()).toEqual(['resize', 'scroll']);
    } finally {
      Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true });
    }
  });

  it('a Modal does not touch it; without visualViewport the CSS fallback applies', () => {
    Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true });
    const { container } = render(<Sheet open title="S" onClose={() => {}}>x</Sheet>);
    expect(container.querySelector<HTMLElement>('.k-backdrop')!.style.getPropertyValue('--vv-h')).toBe('');
    cleanup();
    const vv = Object.assign(new EventTarget(), { height: 500, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    const m = render(<Modal open title="M" onClose={() => {}}>x</Modal>);
    expect(m.container.querySelector<HTMLElement>('.k-backdrop')!.style.getPropertyValue('--vv-h')).toBe('');
    Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true });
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

describe('contrast', () => {
  const themes = [
    ['light', vars(/:root\s*\{([^}]*)\}/)],
    ['dark', vars(/\[data-theme='dark'\]\s*\{([^}]*)\}/)],
  ] as const;
  for (const [name, v] of themes) {
    const light = name === 'light';
    const surfaces = [v.card ?? '#ffffff', v.bg];
    it(`${name}: muted text >= 4.5`, () => {
      for (const s of surfaces) expect(contrast(v.muted, s)).toBeGreaterThanOrEqual(4.5);
    });
    it(`${name}: badge and stat text tones >= 4.5 on their tinted backgrounds`, () => {
      for (const tone of ['green', 'coral', 'gold', 'blue', 'purple']) {
        const fg = v[`${tone}-text`];
        expect(fg, tone).toBeTruthy();
        for (const s of surfaces) {
          const tint = mix(v[tone], s, 0.14);
          expect(contrast(fg, tint), `${name} ${tone} on ${s}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      void light;
    });
  }
});

describe('nested overlays', () => {
  it('scroll lock is counted', async () => {
    const a = render(<Modal open title="A" onClose={() => {}}>a</Modal>);
    const b = render(<Sheet open title="B" onClose={() => {}}>b</Sheet>);
    expect(document.body.style.overflow).toBe('hidden');
    a.unmount();
    await new Promise((r) => setTimeout(r, 30));
    expect(document.body.style.overflow).toBe('hidden');
    b.unmount();
    await waitFor(() => expect(document.body.style.overflow).toBe(''));
  });
});

describe('overlay focus and backdrop', () => {
  it('prefers [data-autofocus], then first body focusable, then Close', () => {
    const { unmount } = render(<Modal open title="T" onClose={() => {}}><input aria-label="one" /><input aria-label="two" data-autofocus /></Modal>);
    expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('two');
    unmount();
    render(<Modal open title="T" onClose={() => {}}><input aria-label="one" /></Modal>);
    expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('one');
    cleanup();
    render(<Modal open title="T" onClose={() => {}}><p>none</p></Modal>);
    expect(document.activeElement!.getAttribute('aria-label')).toBe('Close');
  });
  it('press started inside the dialog and released on the backdrop does not close', () => {
    const onClose = vi.fn();
    const { container } = render(<Modal open title="T" onClose={onClose}><p>body</p></Modal>);
    const bd = container.querySelector('.k-backdrop')!;
    fireEvent.pointerDown(screen.getByText('body'));
    fireEvent.click(bd);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(bd);
    fireEvent.click(bd);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Table on narrow screens', () => {
  it('labels every cell with its column header so rows can collapse into cards below 900px', () => {
    const { container } = render(<Table columns={[{ key: 'a', header: 'Name' }, { key: 'b', header: 'Amount', align: 'right' }]} rows={[{ a: 'x', b: '1,00 €' }]} empty="-" />);
    expect([...container.querySelectorAll('td')].map((td) => td.getAttribute('data-label'))).toEqual(['Name', 'Amount']);
    const css = readFileSync('src/ui/styles/kit.css', 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/@media \(max-width: 899\.98px\) \{ \.k-table thead/);
  });
});

describe('non-dismissible overlays (one-time secrets)', () => {
  for (const [name, C] of [['Modal', Modal], ['Sheet', Sheet]] as const) {
    it(`${name} dismissible=false: Esc and backdrop do nothing, no close button`, () => {
      const onClose = vi.fn();
      const { container } = render(<C open title="T" dismissible={false} onClose={onClose}><button>Done</button></C>);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      const bd = container.querySelector('.k-backdrop')!;
      fireEvent.pointerDown(bd);
      fireEvent.click(bd);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
  }
});

describe('Table row header', () => {
  it('rowHeader renders the first column as th scope=row, labelled for narrow screens', () => {
    const { container } = render(<Table rowHeader columns={[{ key: 'a', header: 'Name' }, { key: 'b', header: 'Amount' }]} rows={[{ a: 'x', b: '1' }]} empty="-" />);
    const th = container.querySelector('tbody th')!;
    expect(th.getAttribute('scope')).toBe('row');
    expect(th.getAttribute('data-label')).toBe('Name');
    expect(th.textContent).toBe('x');
    expect(container.querySelectorAll('tbody td')).toHaveLength(1);
    expect(screen.getByRole('rowheader', { name: 'x' })).toBeTruthy();
  });
});
