// Screenshot harness. Run with `npm run shots -- <route...>` (default: dashboard); not part of `npm test`.
// Starts the vite dev server, seeds the in-memory demo vault (`?dev-memory-remote&dev-seed[=member]`)
// and saves shots/<route>-<viewport>-<role>.png for every viewport × role. Fails on any page error or
// console error, when the phone tab bar would cover the end of a page, and when content overflows its card.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
// the script runs under node's type stripping, which needs the explicit extension
// @ts-expect-error TS5097
import { writeXlsx } from '../../src/export/xlsx.ts';

const PORT = 5198;
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = process.env.SHOTS_OUT ?? 'shots';
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'desktop-wide', width: 1920, height: 1080 },
  { name: 'ipad-portrait', width: 1024, height: 1366 },
  { name: 'ipad-landscape', width: 1366, height: 1024 },
  { name: 'tablet-narrow', width: 820, height: 1180 }, // 700–899 band: tables shown as one card per row
  { name: 'iphone', width: 390, height: 844 },
];
/** Extra viewport for the printable report (`reports/print…` routes only): A4 at 96 dpi, screen and print media. */
const A4 = { name: 'a4', width: 794, height: 1123 };
const isPrintRoute = (r: string) => r.startsWith('reports/print');
/** Sizes held in the hand: 44 px touch targets apply. */
const isTouch = (vp: string) => vp === 'iphone' || vp === 'tablet-narrow';

const ROLES = [
  { name: 'admin', seed: 'dev-seed' },
  { name: 'member', seed: 'dev-seed=member' },
];

const args = process.argv.slice(2).filter((a) => a !== '--');
if (args.length === 0) args.push('dashboard');
/**
 * Signed-in routes may name seeded ids: `s/{main}/debts`, `s/{fx}/currency`, `s/{main}/debts?id={debt}`
 * (resolved per role from the seed; a route whose id the role does not have is skipped for it).
 * `auth:lock`, `auth:join`, `auth:setup`, `auth:recovery` are shot after locking; `auth:mode` (first-visit device
 * choice) in a fresh, unseeded page. People and Import are admin-only (members are redirected): admin only.
 */
const routes = args.filter((r) => !r.startsWith('auth:') && !r.startsWith('ui:'));
/**
 * `ui:invite` (admin): the invite dialog (Reset password for the seeded member) at desktop, tablet-narrow and iphone.
 * `ui:rowimport` (admin): the Import screen with an invented transaction list (built at run time in a temp dir, never committed): kind switch, category mapping and preview, at every viewport.
 * `ui:overlays` (both roles): the More sheet (iphone), the profile menu after a refresh (desktop, tablet-narrow, iphone), the add form as a modal (desktop) and as a sheet (iphone), and a
 * Transactions row menu (tablet-narrow), and (admin) the loan's link-existing-payments picker, edit form and delete dialog (desktop, iphone), each checked for overflow and accessibility while open.
 */
const uiStates = args.filter((r) => r.startsWith('ui:'));
const authRoutes = args.filter((r) => r.startsWith('auth:'));
const ADMIN_ONLY = new Set(['people', 'import']);
const fileName = (route: string) => route.replace(/[{}]/g, '').replace(/[^A-Za-z0-9_-]+/g, '-');

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('dev server did not start');
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await page.waitForTimeout(250);
}

/** Review focus: on a phone the end of the page scrolls clear of the fixed tab bar. */
async function checkTabBarClearance(page: Page, label: string): Promise<void> {
  const r = await page.evaluate(() => {
    if (!document.querySelector('.shell')) return 'no-shell' as const; // e.g. the print view
    const main = document.querySelector<HTMLElement>('.shell-main');
    const bar = document.querySelector<HTMLElement>('.tabbar');
    if (!main || !bar) return null;
    window.scrollTo(0, document.documentElement.scrollHeight);
    const pad = parseFloat(getComputedStyle(main).paddingBottom);
    const contentBottom = main.getBoundingClientRect().bottom - pad;
    return { contentBottom, barTop: bar.getBoundingClientRect().top, pad, barHeight: bar.getBoundingClientRect().height };
  });
  if (r === 'no-shell') return;
  if (!r) throw new Error(`${label}: tab bar missing on phone`);
  if (r.pad < r.barHeight || r.contentBottom > r.barTop + 0.5)
    throw new Error(`${label}: tab bar covers content (content bottom ${r.contentBottom}, bar top ${r.barTop}, padding ${r.pad}, bar ${r.barHeight})`);
  await page.evaluate(() => window.scrollTo(0, 0));
}

/**
 * Nothing may overflow horizontally: cards, stat cards, tables and legends must not scroll sideways, and no
 * visible descendant may stick out of its card (text boxes, numbers, chart parts).
 */
async function checkNoOverflow(page: Page, label: string): Promise<void> {
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const name = (el: Element) => {
      const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') ?? '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).join('.') : ''}`;
    };
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') return false;
      if (el.closest('.sr-only')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const boxes = ['.k-card', '.k-stat', '.k-table-wrap', '.k-table', '.c-legend', '.c-legend-inline', '.dash-flow', '.dash-chip', '.shell-main'];
    for (const el of document.querySelectorAll<HTMLElement>(boxes.join(','))) {
      if (!visible(el)) continue;
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${name(el)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`);
    }
    for (const card of document.querySelectorAll<HTMLElement>('.k-card, .k-stat')) {
      if (!visible(card)) continue;
      const c = card.getBoundingClientRect();
      for (const el of card.querySelectorAll('*')) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.left < c.left - 1 || r.right > c.right + 1) {
          out.push(`${name(el)} "${(el.textContent ?? '').trim().slice(0, 30)}" sticks out of ${name(card)} (${Math.round(r.left)}–${Math.round(r.right)} vs ${Math.round(c.left)}–${Math.round(c.right)})`);
          break;
        }
      }
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${window.innerWidth})`);
    return out;
  });
  if (bad.length > 0) throw new Error(`${label}: horizontal overflow\n  ${bad.slice(0, 10).join('\n  ')}`);
}


/**
 * Accessibility spot check. On touch sizes (phone and narrow tablet) every visible control is at least 44x44 CSS px;
 * documented exemptions: inline text links inside running text (a link that shares its parent with other text), and
 * visually hidden (.sr-only) elements. At every size: every svg[role=img] has an accessible name, every img has alt,
 * every aria-labelledby / aria-describedby points at existing elements with text, and every visible button, link,
 * dialog and menu item has an accessible name.
 */
async function checkA11y(page: Page, label: string, touch = true): Promise<void> {
  const bad = await page.evaluate((touch) => {
    const out: string[] = [];
    const name = (el: Element) => {
      const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') ?? '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).join('.') : ''} "${(el.textContent ?? '').trim().slice(0, 24)}"`;
    };
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || el.closest('.sr-only')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const inlineInText = (el: Element) => {
      if (el.tagName !== 'A' || !el.parentElement) return false;
      const own = Array.from(el.parentElement.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
      return own && getComputedStyle(el).display === 'inline';
    };
    for (const el of document.querySelectorAll('button, a[href], [role=button], input[type=checkbox], select')) {
      if (!touch || !visible(el) || inlineInText(el)) continue;
      // a checkbox wrapped in (or tied to) a label is hit through the label
      const target = el.tagName === 'INPUT' ? el.closest('label') ?? el : el;
      const r = target.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) out.push(`${name(el)} is ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    for (const el of document.querySelectorAll('svg[role=img]')) {
      const named = el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby') || el.querySelector('title')?.textContent?.trim();
      if (!named) out.push(`svg[role=img] without a name: ${name(el)}`);
    }
    for (const el of document.querySelectorAll('img')) if (!el.hasAttribute('alt')) out.push(`img without alt: ${el.getAttribute('src')}`);
    const refText = (ids: string) =>
      ids
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id))
        .map((r) => (r ? (r.getAttribute('aria-label') ?? r.textContent ?? '').trim() : null));
    for (const attr of ['aria-labelledby', 'aria-describedby']) {
      for (const el of document.querySelectorAll(`[${attr}]`)) {
        const texts = refText(el.getAttribute(attr) ?? '');
        if (texts.length === 0 || texts.some((x) => x === null)) out.push(`${attr} points at a missing element: ${name(el)} -> "${el.getAttribute(attr)}"`);
        else if (texts.every((x) => !x)) out.push(`${attr} points at elements without text: ${name(el)}`);
      }
    }
    const accName = (el: Element) =>
      el.getAttribute('aria-label')?.trim() ||
      (el.getAttribute('aria-labelledby') ? refText(el.getAttribute('aria-labelledby')!).join(' ').trim() : '') ||
      (el.textContent ?? '').trim() ||
      el.getAttribute('title')?.trim() ||
      Array.from(el.querySelectorAll('img[alt]')).map((i) => i.getAttribute('alt')).join(' ').trim();
    for (const el of document.querySelectorAll('button, a[href], [role=button], [role=menuitem], [role=dialog], [role=alertdialog]')) {
      if (!visible(el)) continue;
      if (!accName(el)) out.push(`no accessible name: ${name(el)}`);
    }
    return out;
  }, touch);
  if (bad.length > 0) throw new Error(`${label}: accessibility\n  ${bad.slice(0, 15).join('\n  ')}`);
}

/** One screenshot at a viewport: overflow check, then the full page height. */
async function shoot(page: Page, vp: { name: string; width: number; height: number }, label: string, file: string): Promise<void> {
  await page.setViewportSize({ width: vp.width, height: vp.height });
  await settle(page);
  await checkNoOverflow(page, label);
  await checkA11y(page, label, isTouch(vp.name));
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  if (h > vp.height) {
    await page.setViewportSize({ width: vp.width, height: h });
    await settle(page);
  }
  await page.screenshot({ path: file, animations: 'disabled' });
  await page.setViewportSize({ width: vp.width, height: vp.height });
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', detached: true });
  // npx starts vite as a child: stop the whole process group, or a vite server outlives the run
  const stopServer = () => {
    try {
      process.kill(-server.pid!, 'SIGTERM');
    } catch {
      /* already gone */
    }
  };
  const saved: string[] = [];
  const errors: string[] = [];
  try {
    await waitForServer();
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    for (const role of ROLES) {
      const ctx = await browser.newContext({ viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height } });
      const page = await ctx.newPage();
      // the print view opens the print dialog once after rendering: never in the screenshot run
      await page.addInitScript(() => {
        window.print = () => undefined;
      });
      page.setDefaultTimeout(90_000);
      page.on('pageerror', (e) => errors.push(`[${role.name}] page error: ${String(e)}`));
      page.on('requestfailed', (r) => errors.push(`[${role.name}] request failed: ${r.url()}`));
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(`[${role.name}] HTTP ${r.status()}: ${r.url()}`);
      });
      page.on('console', (m) => {
        // the dev server's own HMR client: its websocket is (correctly) blocked by the app's CSP; not in builds
        if (m.location().url.endsWith('/@vite/client')) return;
        if (m.type() === 'error') errors.push(`[${role.name}] console error: ${m.text()} (${m.location().url})`);
      });
      // the memory remote lives as long as the page: seed once per role, then only change hash and size
      await page.goto(`${BASE}?dev-memory-remote&${role.seed}#/lock`);
      await page.waitForFunction(() => document.documentElement.dataset.devSeed === 'done', undefined, { timeout: 120_000 });
      const ids = JSON.parse((await page.evaluate(() => document.documentElement.dataset.devSpaces)) ?? '{}') as Record<string, string>;
      const resolve = (r: string): string | null => {
        let ok = true;
        const out = r.replace(/\{(\w+)\}/g, (_, k: string) => {
          if (!ids[k]) ok = false;
          return encodeURIComponent(ids[k] ?? '');
        });
        return ok ? out : null;
      };
      const mine = routes.filter((r) => resolve(r) !== null && !(role.name === 'member' && ADMIN_ONLY.has(r.split(/[/?]/)[0])));
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        for (const route of mine) {
          const target = resolve(route)!;
          await page.evaluate((r) => {
            location.hash = '#/' + r;
          }, target);
          await settle(page);
          const landed = await page.evaluate(() => location.hash);
          if (landed !== '#/' + target && !target.startsWith('dashboard')) throw new Error(`${route} ${role.name}: redirected to ${landed}`);
          if (vp.name === 'iphone') await checkTabBarClearance(page, `${route} ${vp.name} ${role.name}`);
          await checkNoOverflow(page, `${route} ${vp.name} ${role.name}`);
          await checkA11y(page, `${route} ${vp.name} ${role.name}`, isTouch(vp.name));
          const file = `${OUT}/${fileName(route)}-${vp.name}-${role.name}.png`;
          // grow the window to the page height instead of a stitched full-page shot, so fixed and sticky
          // parts (tab bar, sidebar) sit where a user sees them at the end of the page
          const h = await page.evaluate(() => document.documentElement.scrollHeight);
          if (h > vp.height) {
            await page.setViewportSize({ width: vp.width, height: h });
            await settle(page);
          }
          await page.screenshot({ path: file, animations: 'disabled' });
          await page.setViewportSize({ width: vp.width, height: vp.height });
          saved.push(file);
        }
      }
      if (role.name === 'admin' && uiStates.includes('ui:invite')) {
        for (const vp of VIEWPORTS.filter((v) => v.name === 'desktop' || v.name === 'tablet-narrow' || v.name === 'iphone')) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.evaluate(() => {
            location.hash = '#/people';
          });
          await settle(page);
          await page.getByRole('button', { name: 'Reset password' }).first().click();
          await page.getByRole('dialog', { name: /Invite for/ }).waitFor();
          const file = `${OUT}/ui-invite-${vp.name}-${role.name}.png`;
          await settle(page);
          await checkNoOverflow(page, `ui:invite ${vp.name}`);
          await checkA11y(page, `ui:invite ${vp.name}`, isTouch(vp.name));
          await page.screenshot({ path: file, animations: 'disabled' }); // viewport only: the dialog is fixed
          saved.push(file);
          await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
        }
      }
      if (role.name === 'admin' && uiStates.includes('ui:rowimport')) {
        // invented data, written to a temp dir for this run only
        const dir = mkdtempSync(join(tmpdir(), 'rowimport-'));
        const file = join(dir, 'list.xlsx');
        const cats = ['Groceries', 'Transport', 'Leisure', 'Utilities', ''];
        const rows: (string | number | null)[][] = [['Date', 'Description', 'Amount', 'Category']];
        for (let i = 0; i < 40; i++) rows.push([`2026-0${1 + (i % 4)}-${String(1 + (i % 27)).padStart(2, '0')}`, `Invented payment ${i + 1}`, -(5 + i * 1.25), cats[i % cats.length]]);
        rows.push(['2026-02-28', 'Invented pay', 1500, 'Pay'], ['Total', null, 1234.5, null]);
        writeFileSync(file, writeXlsx([{ name: 'List', rows }]));
        try {
          for (const vp of VIEWPORTS) {
            await page.setViewportSize({ width: vp.width, height: vp.height });
            await page.evaluate(() => {
              location.hash = '#/import';
            });
            await settle(page);
            const label = `ui:rowimport ${vp.name}`;
            await shoot(page, vp, `${label} period`, `${OUT}/ui-rowimport-kind-${vp.name}-${role.name}.png`);
            saved.push(`${OUT}/ui-rowimport-kind-${vp.name}-${role.name}.png`);
            await page.getByRole('radio', { name: 'Transaction list (one row per transaction)' }).click();
            await page.getByLabel('Workbook (.xlsx)').setInputFiles(file);
            await page.getByRole('heading', { name: 'Preview' }).waitFor();
            await page.getByRole('heading', { name: 'Categories' }).scrollIntoViewIfNeeded();
            await shoot(page, vp, `${label} mapping`, `${OUT}/ui-rowimport-mapping-${vp.name}-${role.name}.png`);
            saved.push(`${OUT}/ui-rowimport-mapping-${vp.name}-${role.name}.png`);
            await page.getByLabel('Category for Leisure').selectOption('skip');
            await shoot(page, vp, `${label} preview`, `${OUT}/ui-rowimport-preview-${vp.name}-${role.name}.png`);
            saved.push(`${OUT}/ui-rowimport-preview-${vp.name}-${role.name}.png`);
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      if (uiStates.includes('ui:overlays')) {
        const vpOf = (n: string) => VIEWPORTS.find((v) => v.name === n)!;
        const open = async (vpName: string, hash: string, what: string, act: () => Promise<void>, close: () => Promise<void>) => {
          const vp = vpOf(vpName);
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.evaluate((h) => {
            location.hash = h;
          }, hash);
          await settle(page);
          await act();
          await settle(page);
          const label = `ui:overlays ${what} ${vp.name} ${role.name}`;
          await checkNoOverflow(page, label);
          await checkA11y(page, label, isTouch(vp.name));
          const file = `${OUT}/ui-${what}-${vp.name}-${role.name}.png`;
          await page.screenshot({ path: file, animations: 'disabled' }); // viewport only: overlays are fixed
          saved.push(file);
          await close();
          await settle(page);
        };
        const esc = () => page.keyboard.press('Escape');
        await open('iphone', '#/dashboard', 'more-sheet', async () => {
          await page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'More' }).click();
          await page.getByRole('dialog').waitFor();
        }, esc);
        // the refresh button in the top bar, then the profile menu with "Last synced"
        for (const vp of ['desktop', 'tablet-narrow', 'iphone']) {
          await open(vp, '#/dashboard', 'profile-menu', async () => {
            await page.getByRole('button', { name: 'Refresh' }).first().click();
            await page.getByRole('status').filter({ hasText: /^Updated \d\d:\d\d$/ }).waitFor();
            await page.getByRole('button', { name: 'Profile' }).click();
            await page.getByText(/^Last synced \d\d:\d\d$/).waitFor();
          }, esc);
        }
        for (const vp of ['desktop', 'iphone']) {
          await open(vp, '#/transactions?add=1', 'txform', async () => {
            await page.getByRole('dialog', { name: 'Add transaction' }).waitFor();
          }, esc);
        }
        for (const vp of ['desktop', 'iphone']) {
          await open(vp, '#/transactions?add=1', 'txform-income', async () => {
            const dlg = page.getByRole('dialog', { name: 'Add transaction' });
            await dlg.waitFor();
            await dlg.getByRole('tab', { name: 'Income' }).click();
          }, esc);
        }
        // select mode with "Select all in list" active, and the bulk delete confirm dialog (never confirmed)
        const selectAll = async () => {
          await page.getByRole('button', { name: 'Select', exact: true }).click();
          await page.getByRole('button', { name: /^Select all in list/ }).click();
          await page.getByText(/^\d+ selected$/).waitFor();
        };
        const doneSelecting = () => page.getByRole('button', { name: 'Done', exact: true }).click();
        for (const vp of ['desktop', 'iphone']) {
          await open(vp, '#/transactions', 'tx-select-all', selectAll, doneSelecting);
        }
        for (const vp of ['desktop', 'iphone']) {
          await open(vp, '#/transactions', 'tx-delete-confirm', async () => {
            await selectAll();
            await page.getByRole('button', { name: 'Delete selected' }).click();
            await page.getByRole('dialog', { name: 'Delete selected items' }).waitFor();
          }, async () => {
            await esc();
            await doneSelecting();
          });
        }
        // the loan detail's "Link existing payments" picker with two rows checked (admin: the seeded loan lives in the personal space)
        if (ids.debt) {
          for (const vp of ['desktop', 'iphone']) {
            await open(vp, `#/s/${encodeURIComponent(ids.main)}/debts?id=${encodeURIComponent(ids.debt)}`, 'debt-link-picker', async () => {
              await page.getByRole('button', { name: 'Link existing payments' }).click();
              const dlg = page.getByRole('dialog', { name: 'Link existing payments' });
              await dlg.waitFor();
              const boxes = dlg.getByRole('checkbox');
              if ((await boxes.count()) < 2) throw new Error('ui:overlays debt-link-picker: expected unlinked expenses in the seed');
              await boxes.nth(0).check();
              await boxes.nth(1).check();
            }, esc);
            // the loan's edit form, and its delete dialog with the name typed (nothing is deleted: closed with Escape)
            await open(vp, `#/s/${encodeURIComponent(ids.main)}/debts?id=${encodeURIComponent(ids.debt)}`, 'debt-edit', async () => {
              await page.getByRole('button', { name: 'Edit', exact: true }).click();
              await page.getByRole('dialog', { name: 'Edit loan' }).waitFor();
            }, esc);
            await open(vp, `#/s/${encodeURIComponent(ids.main)}/debts?id=${encodeURIComponent(ids.debt)}`, 'debt-delete', async () => {
              const name = (await page.locator('.dash-title').first().textContent())?.trim() ?? '';
              await page.getByRole('button', { name: 'Delete loan' }).click();
              const dlg = page.getByRole('dialog', { name: 'Delete loan' });
              await dlg.waitFor();
              await dlg.getByRole('textbox').fill(name);
              if (await dlg.getByRole('button', { name: 'Delete loan' }).isDisabled()) throw new Error('ui:overlays debt-delete: the typed name did not enable Delete');
            }, esc);
          }
        }
        await open('tablet-narrow', '#/transactions', 'row-menu', async () => {
          await page.getByRole('button', { name: 'More actions' }).first().click();
          await page.getByRole('menu').waitFor();
        }, esc);
        if (await page.getByRole('dialog').count()) throw new Error(`ui:overlays ${role.name}: an overlay did not close`);
      }
      // the printable report at A4 width: as on screen and as printed (print media, light palette)
      for (const route of routes.filter(isPrintRoute)) {
        await page.setViewportSize({ width: A4.width, height: A4.height });
        await page.evaluate((r) => {
          location.hash = '#/' + r;
        }, route);
        for (const media of ['screen', 'print'] as const) {
          await page.emulateMedia({ media });
          await settle(page);
          const label = `${route} ${A4.name}-${media} ${role.name}`;
          await checkNoOverflow(page, label);
          const file = `${OUT}/${fileName(route)}-${A4.name}${media === 'print' ? '-print' : ''}-${role.name}.png`;
          const h = await page.evaluate(() => document.documentElement.scrollHeight);
          if (h > A4.height) {
            await page.setViewportSize({ width: A4.width, height: h });
            await settle(page);
          }
          await page.screenshot({ path: file, animations: 'disabled' });
          await page.setViewportSize({ width: A4.width, height: A4.height });
          saved.push(file);
        }
        // the same page as a PDF file (what "Save as PDF" produces), for a look at the page breaks
        const pdf = `${OUT}/${fileName(route)}-${role.name}.pdf`;
        await page.pdf({ path: pdf, format: 'A4', preferCSSPageSize: true, printBackground: true });
        saved.push(pdf);
        await page.emulateMedia({ media: 'screen' });
      }
      // auth screens (no shell): lock the seeded session, then lock / join / setup / recovery at every size
      const locked = authRoutes.filter((r) => r !== 'auth:mode');
      if (locked.length > 0) {
        await page.setViewportSize({ width: VIEWPORTS[0].width, height: VIEWPORTS[0].height });
        await page.evaluate(() => {
          location.hash = '#/dashboard';
        });
        await settle(page);
        await page.getByRole('button', { name: 'Profile' }).click();
        await page.getByRole('button', { name: 'Lock', exact: true }).click();
        await page.waitForFunction(() => location.hash === '#/lock');
        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          for (const route of locked) {
            const name = route.slice('auth:'.length);
            await page.evaluate((r) => {
              location.hash = '#/' + (r === 'recovery' ? 'lock' : r);
            }, name);
            await settle(page);
            if (name === 'recovery') {
              await page.getByRole('button', { name: 'Use recovery phrase' }).click();
              await settle(page);
            }
            await shoot(page, vp, `${route} ${vp.name} ${role.name}`, `${OUT}/auth-${name}-${vp.name}-${role.name}.png`);
            saved.push(`${OUT}/auth-${name}-${vp.name}-${role.name}.png`);
            if (name === 'recovery') {
              await page.getByRole('button', { name: 'Back', exact: true }).click();
              await settle(page);
            }
          }
        }
      }
      await ctx.close();
    }
    if (authRoutes.includes('auth:mode')) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(`[mode] page error: ${String(e)}`));
      page.on('console', (m) => {
        if (m.location().url.endsWith('/@vite/client')) return;
        if (m.type() === 'error') errors.push(`[mode] console error: ${m.text()} (${m.location().url})`);
      });
      await page.goto(`${BASE}?dev-memory-remote#/lock`);
      await page.getByText('Where are you using this app?').waitFor();
      for (const vp of VIEWPORTS) {
        const file = `${OUT}/auth-mode-${vp.name}.png`;
        await shoot(page, vp, `auth:mode ${vp.name}`, file);
        saved.push(file);
      }
      await ctx.close();
    }
    await browser.close();
  } finally {
    stopServer();
  }
  for (const f of saved) console.log(f);
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    throw new Error(`${errors.length} page/console error(s)`);
  }
  console.log(`SHOTS OK: ${saved.length} screenshots in ${OUT}/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
