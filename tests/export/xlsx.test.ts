import { describe, expect, it, vi } from 'vitest';

// the app's own zip code must never use fflate's asynchronous API: it starts blob: Workers, blocked by the CSP
vi.mock('fflate', async (orig) => {
  const real = await orig<typeof import('fflate')>();
  const no = (name: string) => () => {
    throw new Error(`async fflate.${name} used`);
  };
  return { ...real, zip: no('zip'), unzip: no('unzip'), deflate: no('deflate'), inflate: no('inflate') };
});
import readExcelFile from 'read-excel-file/node';
import { columnName, escapeXml, writeXlsx } from '../../src/export/xlsx';
import { readWorkbook } from '../../src/import/excel';

describe('xlsx writer', () => {
  it('column names', () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });

  it('escapes XML and drops characters XML cannot hold', () => {
    expect(escapeXml('a<b>&"c"\u0001\td')).toBe('a&lt;b&gt;&amp;&quot;c&quot;\td');
  });

  it('round-trips strings, numbers and empty cells across more than 26 columns', async () => {
    const wide = Array.from({ length: 30 }, (_, i) => `H${i}`);
    const bytes = writeXlsx([
      { name: 'Sheet A', rows: [['Name', 'Amount'], ['x & <y>', 12.5], ['Ünïcode ğış', -3], [null, 0]] },
      { name: 'Sheet B', rows: [wide, wide.map((_, i) => i)] },
    ]);
    const sheets = await readExcelFile(Buffer.from(bytes));
    expect(sheets.map((s) => s.sheet)).toEqual(['Sheet A', 'Sheet B']);
    expect(sheets[0].data).toEqual([['Name', 'Amount'], ['x & <y>', 12.5], ['Ünïcode ğış', -3], [null, 0]]);
    expect(sheets[1].data[1][29]).toBe(29);
    expect(sheets[1].data[0][26]).toBe('H26');
  });

  it('readWorkbook reads a workbook larger than 600 KB', async () => {
    const rows: (string | number)[][] = [['Date', 'Note', 'Amount']];
    for (let i = 0; i < 40_000; i++) rows.push([`2026-11-${String((i % 28) + 1).padStart(2, '0')}`, `note ${i} ${(i * 7919) % 100_003}`, i / 100]);
    const bytes = writeXlsx([{ name: 'Data', rows }]);
    expect(bytes.length).toBeGreaterThan(600_000);
    const wb = await readWorkbook(new Blob([bytes as BlobPart]));
    expect(wb.sheets[0].rows).toHaveLength(40_001);
    expect(wb.sheets[0].rows[40_000]).toEqual([`2026-11-${String((39_999 % 28) + 1).padStart(2, '0')}`, `note 39999 ${(39_999 * 7919) % 100_003}`, 399.99]);
  });

  it('readWorkbook on a file that is not a zip fails with the reader error', async () => {
    await expect(readWorkbook(new Blob([new Uint8Array([1, 2, 3, 4])]))).rejects.toThrow();
  });
});
