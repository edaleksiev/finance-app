// Screenshot harness. Run with `npm run shots -- <route...>` (default: dashboard); not part of `npm test`.
// Starts the vite dev server, seeds the in-memory demo vault (`?dev-memory-remote&dev-seed[=member]`)
// and saves shots/<route>-<viewport>-<role>.png for every viewport × role. Fails on any page error or
// console error, and when the phone tab bar would cover the end of a page.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright-core';

const PORT = 5198;
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = process.env.SHOTS_OUT ?? 'shots';
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'ipad-portrait', width: 1024, height: 1366 },
  { name: 'ipad-landscape', width: 1366, height: 1024 },
  { name: 'iphone', width: 390, height: 844 },
];
const ROLES = [
  { name: 'admin', seed: 'dev-seed' },
  { name: 'member', seed: 'dev-seed=member' },
];

const routes = process.argv.slice(2).filter((a) => a !== '--');
if (routes.length === 0) routes.push('dashboard');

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
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        for (const route of routes) {
          await page.evaluate((r) => {
            location.hash = '#/' + r;
          }, route);
          await settle(page);
          if (vp.name === 'iphone') await checkTabBarClearance(page, `${route} ${vp.name} ${role.name}`);
          const file = `${OUT}/${route.replace(/[^A-Za-z0-9_-]+/g, '-')}-${vp.name}-${role.name}.png`;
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
