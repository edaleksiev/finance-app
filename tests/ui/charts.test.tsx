// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import { BarPairs } from '../../src/ui/charts/BarPairs';
import { Donut } from '../../src/ui/charts/Donut';
import { Sparkline } from '../../src/ui/charts/Sparkline';
import { DEFAULT_FORMAT } from '../../src/core/money';

afterEach(cleanup);
function attrsBad(el: Element): string[] {
  const bad: string[] = [];
  el.querySelectorAll('*').forEach((n) => [...n.attributes].forEach((a) => { if (/NaN|Infinity/.test(a.value)) bad.push(`${n.tagName}.${a.name}=${a.value}`); }));
  return bad;
}
const bp = (data: { label: string; income: number; expense: number }[]) => <BarPairs data={data} currency="EUR" format={DEFAULT_FORMAT} />;

describe('BarPairs', () => {
  it('all-zero renders empty state without NaN', () => {
    const { container } = render(bp([{ label: 'A', income: 0, expense: 0 }]));
    expect(container.querySelector('.k-empty')).toBeTruthy();
    expect(attrsBad(container)).toEqual([]);
  });
  it('single point has no NaN and aria-label with totals', () => {
    const { container } = render(bp([{ label: 'Jan', income: 123456, expense: 5000 }]));
    expect(attrsBad(container)).toEqual([]);
    const label = container.querySelector('[role="img"]')!.getAttribute('aria-label')!;
    expect(label).toContain('1.234,56 €');
    expect(label).toContain('50,00 €');
    expect(container.querySelector('table.sr-only')).toBeTruthy();
    expect(container.querySelectorAll('path title').length).toBe(2);
  });
  it('thins x labels to at most 8', () => {
    const data = Array.from({ length: 31 }, (_, i) => ({ label: `d${i}`, income: 100 * i, expense: 50 }));
    const { container } = render(bp(data));
    expect(container.querySelectorAll('text.c-xl').length).toBeLessThanOrEqual(8);
    expect(attrsBad(container)).toEqual([]);
  });
});

describe('Donut', () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `S${i}`, value: (i + 1) * 100 }));
  it('merges beyond 5 slices into Other', () => {
    const { container } = render(<Donut slices={mk(8)} centerLabel="Total" centerValue="36,00 €" />);
    expect(container.querySelectorAll('.c-legend li').length).toBe(6);
    expect(container.querySelector('.c-legend')!.textContent).toContain('Other');
    expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('36,00 €');
    expect(attrsBad(container)).toEqual([]);
  });
  it('single slice draws a full ring', () => {
    const { container } = render(<Donut slices={[{ label: 'X', value: 500 }]} centerLabel="T" centerValue="5" />);
    expect(container.querySelector('circle.c-arc')).toBeTruthy();
    expect(attrsBad(container)).toEqual([]);
  });
  it('all-zero renders empty', () => {
    const { container } = render(<Donut slices={[{ label: 'X', value: 0 }]} centerLabel="T" centerValue="0" />);
    expect(container.querySelector('.k-empty')).toBeTruthy();
  });
});

describe('Sparkline', () => {
  it('handles empty, single and flat values', () => {
    for (const v of [[], [5], [0, 0, 0], [1, 3, 2]]) {
      const { container, unmount } = render(<Sparkline values={v} />);
      expect(container.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
      expect(attrsBad(container)).toEqual([]);
      unmount();
    }
  });
});
