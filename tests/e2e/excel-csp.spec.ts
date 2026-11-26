// Browser check of the Excel export/import under the app's Content-Security-Policy (`worker-src 'self'`,
// no blob: workers). Run with `npm run test:e2e` (not part of `npm test`).
// The dev server serves the same index.html (same CSP meta) as the production build; its module graph lets the
// page import the export/import functions directly, so a large workbook can be produced without a remote.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const PORT = 5198;
const APP_URL = `http://127.0.0.1:${PORT}/#/lock`;
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('dev server did not start');
}

async function main(): Promise<void> {
  const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', detached: true });
  // npx starts vite as a child: stop the whole process group, or a vite server outlives the test
  const stopServer = () => {
    try {
      process.kill(-server.pid!, 'SIGTERM');
    } catch {
      /* already gone */
    }
  };
  try {
    await waitForServer();
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const page = await (await browser.newContext()).newPage();
    page.setDefaultTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(APP_URL);
    await page.getByRole('button', { name: 'This is my own device' }).waitFor();

    const r = await page.evaluate(async () => {
      const violations: string[] = [];
      const out0: Record<string, unknown> = {};
      document.addEventListener('securitypolicyviolation', (e) => violations.push(`${e.effectiveDirective} ${e.blockedURI}`));
      const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
      // sanity: the policy really blocks blob: workers in this page
      let blobWorkerBlocked = false;
      try {
        const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })));
        blobWorkerBlocked = await new Promise<boolean>((res) => {
          w.onmessage = () => res(false);
          w.onerror = () => res(true);
          setTimeout(() => res(true), 3000);
        });
        w.terminate();
      } catch {
        blobWorkerBlocked = true;
      }
      await new Promise((res) => setTimeout(res, 100));
      out0.sanityViolations = violations.splice(0); // the sanity check's own violation; from here on none is allowed

      const src = (p: string) => '/src/' + p; // dev-server module paths
      const { exportExcel } = await import(/* @vite-ignore */ src('export/excel.ts'));
      const { readWorkbook } = await import(/* @vite-ignore */ src('import/excel.ts'));
      const { emptyState } = await import(/* @vite-ignore */ src('domain/events.ts'));
      const { periodOf } = await import(/* @vite-ignore */ src('core/period.ts'));
      const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      const make = (n: number) => {
        const st = emptyState();
        st.meta = { id: 'S1', name: 'Space 1', kind: 'personal', currencies: ['EUR'], baseCurrency: 'EUR', periodStartDay: 1, members: [{ userId: 'U1', displayName: 'User A' }] };
        for (let i = 0; i < n; i++) {
          const id = 'T' + i;
          st.tx[id] = { id, kind: 'expense', date: `2026-${String((i % 12) + 1).padStart(2, '0')}-15`, amount: 100 + (i % 977), currency: 'EUR', note: hex(), enteredBy: 'U1' };
        }
        return st;
      };
      const periods = [periodOf('2026-10-15', 1), periodOf('2026-11-15', 1)];
      const withTimeout = <T,>(p: Promise<T>) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), 60_000))]);

      const out: Record<string, unknown> = { csp, blobWorkerBlocked, ...out0 };
      try {
        const small = await withTimeout(exportExcel(make(20_000), periods, 'en')) as Blob;
        out.exportBytes = small.size;
        const big = await withTimeout(exportExcel(make(60_000), periods, 'en')) as Blob;
        out.importBytes = big.size;
        const wb = (await withTimeout(readWorkbook(big))) as { sheets: { name: string; rows: unknown[] }[] };
        out.sheets = wb.sheets.map((s) => [s.name, s.rows.length]);
      } catch (e) {
        out.error = String(e);
      }
      out.violations = violations;
      return out;
    });

    console.log('excel-csp result:', JSON.stringify(r));
    assert.match(String(r.csp), /worker-src 'self'/, 'production CSP meta present');
    assert.equal(r.blobWorkerBlocked, true, 'the CSP blocks blob: workers in this page');
    assert.equal(r.error, undefined, 'export and import complete without errors');
    assert.ok((r.exportBytes as number) > 200_000, 'export file is larger than 200 KB');
    assert.ok((r.importBytes as number) > 600_000, 'imported file is larger than 600 KB');
    assert.deepEqual(r.sheets, [['Summary', 2], ['Transactions', 60_001]]);
    assert.deepEqual(r.violations, [], 'no CSP violations during export and import');
    assert.deepEqual(errors, [], 'no uncaught page errors');
    await browser.close();
    console.log('E2E EXCEL CSP OK: export', r.exportBytes, 'bytes, import', r.importBytes, 'bytes');
  } finally {
    stopServer();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
