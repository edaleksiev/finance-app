// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import { BarPairs, niceMax } from '../../src/ui/charts/BarPairs';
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
    const { container } = render(<Donut slices={mk(8)} centerLabel="Total" centerValue="36,00 €" currency="EUR" />);
    expect(container.querySelectorAll('.c-legend li').length).toBe(6);
    expect(container.querySelector('.c-legend')!.textContent).toContain('Other');
    expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('36,00 €');
    expect(attrsBad(container)).toEqual([]);
  });
  it('single slice draws a full ring', () => {
    const { container } = render(<Donut slices={[{ label: 'X', value: 500 }]} centerLabel="T" centerValue="5" currency="EUR" />);
    expect(container.querySelector('circle.c-arc')).toBeTruthy();
    expect(attrsBad(container)).toEqual([]);
  });
  it('all-zero renders empty', () => {
    const { container } = render(<Donut slices={[{ label: 'X', value: 0 }]} centerLabel="T" centerValue="0" currency="EUR" />);
    expect(container.querySelector('.k-empty')).toBeTruthy();
  });
});

describe('extra', () => {
  it('niceMax', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(1)).toBe(1);
    expect(niceMax(1.3)).toBe(2);
    expect(niceMax(2.2)).toBe(2.5);
    expect(niceMax(4100)).toBe(5000);
    expect(niceMax(7300)).toBe(10000);
  });
  it('BarPairs has 5 gridlines, legend and header cells', () => {
    const { container } = render(bp([{ label: 'A', income: 1000, expense: 400 }]));
    expect(container.querySelectorAll('line.c-grid').length).toBe(5);
    expect(container.querySelector('.c-legend-inline')!.textContent).toContain('Income');
    expect(container.querySelector('.c-legend-inline')!.textContent).toContain('Expense');
    expect(container.querySelector('table.sr-only caption')).toBeTruthy();
    expect(container.querySelectorAll('table.sr-only th[scope="col"]').length).toBe(3);
  });
  it('Donut sorts desc, sums Other, formats via formatAmount, <1%', () => {
    const slices = [
      { label: 'a', value: 100 }, { label: 'b', value: 900 }, { label: 'c', value: 300 }, { label: 'd', value: 200 },
      { label: 'e', value: 700 }, { label: 'f', value: 50 }, { label: 'g', value: 40 }, { label: 'h', value: 1 },
    ];
    const { container } = render(<Donut slices={slices} centerLabel="T" centerValue="x" currency="EUR" />);
    const lis = [...container.querySelectorAll('.c-legend li')];
    expect(lis.map((l) => l.querySelector('.nm')!.textContent)).toEqual(['b', 'e', 'c', 'd', 'a', 'Other']);
    expect(lis[0].querySelector('.vl')!.textContent).toBe('9,00 €');
    expect(lis[5].querySelector('.vl')!.textContent).toBe('0,91 €');
    expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain('9,00 €');
    const one = render(<Donut slices={[{ label: 'big', value: 100000 }, { label: 'tiny', value: 1 }]} centerLabel="T" centerValue="x" currency="EUR" />);
    expect(one.container.querySelector('.c-legend')!.textContent).toContain('<1%');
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
