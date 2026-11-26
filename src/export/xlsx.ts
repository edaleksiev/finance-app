import { strToU8, zipSync } from 'fflate';

/**
 * Minimal .xlsx writer: strings (shared string table), numbers ("0.00"), bold header row.
 * The archive is built with fflate's synchronous zipSync: the asynchronous zip of spreadsheet libraries starts
 * blob: Web Workers for larger files, which the app's Content-Security-Policy (worker-src 'self') blocks.
 */
export type XCell = string | number | null;
export interface XSheet {
  name: string;
  rows: XCell[][];
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

// characters not allowed in XML 1.0 (all C0 controls except tab, line feed, carriage return; lone surrogates)
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function escapeXml(s: string): string {
  return s
    .replace(INVALID_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 0 → A, 25 → Z, 26 → AA */
export function columnName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Sheet names: at most 31 characters, none of []:*?/\ ; unique within the workbook. */
function sheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
    const base = raw.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base.slice(0, 28)} ${k}`;
    used.add(name.toLowerCase());
    return name;
  });
}

// style ids in cellXfs below
const S_BOLD = 1;
const S_NUMBER = 2;

const STYLES =
  XML_HEAD +
  `<styleSheet xmlns="${NS_MAIN}">` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // built-in 2 = "0.00"
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

export function writeXlsx(sheets: XSheet[]): Uint8Array {
  if (sheets.length === 0) throw new Error('no sheets');
  const names = sheetNames(sheets.map((s) => s.name));
  const strings: string[] = [];
  const index = new Map<string, number>();
  let stringRefs = 0;
  const sst = (v: string): number => {
    stringRefs++;
    let i = index.get(v);
    if (i === undefined) {
      i = strings.length;
      strings.push(v);
      index.set(v, i);
    }
    return i;
  };

  const files: Record<string, Uint8Array> = {};
  sheets.forEach((sheet, si) => {
    const parts: string[] = [XML_HEAD, `<worksheet xmlns="${NS_MAIN}"><sheetData>`];
    sheet.rows.forEach((row, ri) => {
      const r = ri + 1;
      parts.push(`<row r="${r}">`);
      row.forEach((v, ci) => {
        if (v === null || v === '') return;
        const ref = columnName(ci) + r;
        if (typeof v === 'number') {
          if (!Number.isFinite(v)) return;
          parts.push(`<c r="${ref}" s="${S_NUMBER}"><v>${v}</v></c>`);
        } else {
          parts.push(`<c r="${ref}" t="s"${ri === 0 ? ` s="${S_BOLD}"` : ''}><v>${sst(v)}</v></c>`);
        }
      });
      parts.push('</row>');
    });
    parts.push('</sheetData></worksheet>');
    files[`xl/worksheets/sheet${si + 1}.xml`] = strToU8(parts.join(''));
  });

  const sstXml: string[] = [XML_HEAD, `<sst xmlns="${NS_MAIN}" count="${stringRefs}" uniqueCount="${strings.length}">`];
  for (const s of strings) sstXml.push(`<si><t xml:space="preserve">${escapeXml(s)}</t></si>`);
  sstXml.push('</sst>');
  files['xl/sharedStrings.xml'] = strToU8(sstXml.join(''));
  files['xl/styles.xml'] = strToU8(STYLES);

  files['xl/workbook.xml'] = strToU8(
    XML_HEAD +
      `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>` +
      names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets></workbook>',
  );
  const n = sheets.length;
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    XML_HEAD +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId${n + 2}" Type="${NS_REL}/sharedStrings" Target="sharedStrings.xml"/>` +
      '</Relationships>',
  );
  files['_rels/.rels'] = strToU8(
    XML_HEAD +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
      '</Relationships>',
  );
  const ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  files['[Content_Types].xml'] = strToU8(
    XML_HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      `<Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/>` +
      names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${ct}.worksheet+xml"/>`).join('') +
      `<Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/>` +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="${ct}.sharedStrings+xml"/>` +
      '</Types>',
  );

  // [Content_Types].xml first, as spreadsheet applications expect
  const ordered: Record<string, Uint8Array> = { '[Content_Types].xml': files['[Content_Types].xml'] };
  for (const [k, v] of Object.entries(files)) if (k !== '[Content_Types].xml') ordered[k] = v;
  return zipSync(ordered, { level: 6 });
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
