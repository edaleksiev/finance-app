// Browser smoke test. Run with `npm run test:e2e` (not part of `npm test`).
// Starts the vite dev server and drives system Chrome via playwright-core.
// Uses the dev-only `?dev-memory-remote` flag: one in-memory remote shared for the page
// lifetime (no reloads in this scenario, so the data survives the lock / join steps).
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, type Page } from 'playwright-core';

const PORT = 5199;
const URL = `http://127.0.0.1:${PORT}/?dev-memory-remote#/lock`;
const SHOTS = process.env.SHOTS_DIR ?? '.superpowers/sdd/plan/screens';
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const PW = ['correct', 'horse', 'battery'].join(' '); // throwaway test value

mkdirSync(SHOTS, { recursive: true });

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
  let n = 0;
  const shot = async (page: Page, name: string) => {
    await page.screenshot({ path: `${SHOTS}/${String(++n).padStart(2, '0')}-${name}.png` });
  };
  try {
    await waitForServer();
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const page = await (await browser.newContext({ viewport: { width: 420, height: 900 } })).newPage();
    page.setDefaultTimeout(60_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(URL);

    // --- own device: setup
    await page.getByRole('button', { name: 'This is my own device' }).click();
    await shot(page, 'lock-own-device');
    await page.getByRole('link', { name: /Set up a new vault/ }).click();
    await page.getByRole('button', { name: 'Next' }).click(); // language
    await page.getByLabel('Repository owner').fill('owner');
    await page.getByLabel('Repository name').fill('repo');
    await page.getByLabel('Access token').fill('token');
    await page.getByRole('button', { name: 'Check repository' }).click();
    await page.getByText('The repository is private and reachable.').waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('Display name').fill('User A');
    await page.getByLabel('New password').fill(PW);
    await page.getByLabel('Repeat password').fill(PW);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('Space name').fill('Space 1');
    await page.getByLabel('Currency code').fill('EUR');
    await page.getByLabel('Period start day').fill('26');
    await shot(page, 'setup-space');
    await page.getByRole('button', { name: 'Create' }).click();
    await page.getByText('Your recovery phrase').waitFor();
    await shot(page, 'setup-phrase');
    await page.getByLabel('I wrote it down').check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Open the app' }).click();
    await page.waitForURL(/#\/dashboard/); // unlock, setup and join land on the dashboard
    await shot(page, 'admin-dashboard');
    // the dashboard's spaces overview replaced the old space list
    await page.getByTestId('spaces').getByRole('button', { name: /Space 1/ }).waitFor();
    await shot(page, 'admin-home');

    // --- admin: shared space + member invite
    await page.evaluate(() => { location.hash = '#/people'; });
    const section = (h: string) => page.locator('section', { has: page.getByRole('heading', { name: h, exact: true }) });
    const newSpace = section('Create space');
    await newSpace.getByLabel('Space name').fill('Space 2');
    await newSpace.getByLabel('Type').selectOption('shared');
    await newSpace.getByLabel('EUR').check();
    await newSpace.getByLabel('Period start day').fill('1');
    await newSpace.getByRole('button', { name: 'Create' }).click();
    await page.getByText('Space created').first().waitFor().catch(async () => {
      await page.locator('[role=status] .ok').first().waitFor();
    });
    const newUser = section('Create user');
    await newUser.getByLabel('Display name').fill('User B');
    await newUser.getByLabel('Space 2').check();
    await newUser.getByRole('button', { name: 'Create' }).click();
    await page.getByRole('heading', { name: 'Invite for User B' }).waitFor();
    const boxes = page.locator('.copybox textarea');
    const code = await boxes.nth(0).inputValue();
    const secret = await boxes.nth(1).inputValue();
    assert.ok(code.length > 20 && /^[A-Za-z0-9-]{11}$/.test(secret.trim()) || secret.trim().length >= 10, 'invite code + secret captured');
    await shot(page, 'invite');
    await page.getByRole('button', { name: 'Done' }).click();

    // --- lock, forget device, shared computer, join as member
    await page.evaluate(() => { location.hash = '#/dashboard'; });
    await page.getByRole('button', { name: 'Profile' }).click();
    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByRole('button', { name: 'Forget this device' }).click();
    await page.getByRole('button', { name: /Shared or work computer/ }).click();
    await shot(page, 'shared-computer');
    await page.getByRole('link', { name: 'Have an invite? Join' }).click();
    await page.getByLabel('Invite code').fill(code);
    await page.getByLabel('Secret', { exact: true }).fill(secret.trim());
    await page.getByLabel('New password').fill(PW);
    await page.getByLabel('Repeat password').fill(PW);
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(/#\/dashboard/);
    await shot(page, 'member-dashboard');
    await page.locator('.profile-name', { hasText: 'User B' }).waitFor({ state: 'attached' });
    await shot(page, 'member-home');

    // --- member sees Space 2 only
    await page.getByTestId('spaces').getByRole('button', { name: /Space 2/ }).waitFor();
    assert.equal(await page.getByText('Space 1').count(), 0, 'member must not see the admin personal space');

    // --- add an expense in Space 2
    // dashboard button on wide screens, the tab bar's centre "+" on a phone
    await page.getByRole('button', { name: 'Add transaction' }).locator('visible=true').first().click();
    // the space was created on People: it has the default categories too
    await page.getByRole('button', { name: /Groceries/ }).waitFor();
    await page.getByLabel('Amount').fill('23,40');
    await page.getByText('Reads as 23,40 €').waitFor();
    await shot(page, 'add-expense');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Saved', { exact: true }).waitFor();
    // the form stays open for the next entry; closing it shows the list behind it
    await page.getByRole('dialog', { name: 'Add transaction' }).getByRole('button', { name: 'Close' }).click();
    await page.getByText(/23[.,]40/).first().waitFor();
    await shot(page, 'tx-list');

    // --- Turkish
    await page.evaluate(() => { location.hash = '#/dashboard'; });
    await page.getByRole('button', { name: 'Profile' }).click();
    await page.getByLabel('Language').selectOption('tr');
    await page.getByText('Dil', { exact: true }).waitFor();
    await shot(page, 'turkish');

    // --- nothing stored in the shared-computer phase
    const ls = await page.evaluate(() => localStorage.length);
    const dbs = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    assert.equal(ls, 0, 'localStorage must be empty');
    assert.deepEqual(dbs, [], 'no IndexedDB databases');
    assert.deepEqual(errors, [], 'no uncaught page errors');
    await browser.close();
    console.log('E2E SMOKE OK (localStorage=0, indexedDB=[]):', n, 'screenshots in', SHOTS);
  } finally {
    stopServer();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
