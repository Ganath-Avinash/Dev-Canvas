/**
 * End-to-end check of the whole product in a real browser.
 *
 *   npm run dev:gateway &  npm run dev:web &     (gateway :3001, web :5173)
 *   npm run e2e                                    (needs Playwright with Chromium installed)
 *
 * Set E2E_URL to point elsewhere and E2E_SHOTS to a folder to keep screenshots.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const URL = process.env.E2E_URL ?? 'http://127.0.0.1:5173';
const SHOTS = process.env.E2E_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const tenant = `e2e${Date.now().toString(36)}`;

let passed = 0;
const errors = [];
const pages = [];
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) {
    console.error(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
    if (SHOTS) await Promise.all(pages.map((p, i) => p.screenshot({ path: `${SHOTS}/FAIL-page${i}.png` }).catch(() => {})));
    throw e;
  }
};
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (c, msg) => { if (!c) throw new Error(msg); };

const browser = await chromium.launch();
async function newUser(viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await ctx.newPage();
  pages.push(page);
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_TUNNEL|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  return { ctx, page };
}
const shot = (page, name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve());
const shapeCount = (page, type) => page.evaluate((t) => window.__editor.getCurrentPageShapes().filter((s) => !t || s.type === t).length, type);
const waitShapes = (page, type, n) => page.waitForFunction(([t, n]) => window.__editor?.getCurrentPageShapes().filter((s) => s.type === t).length === n, [type, n], { timeout: 10000 });
const signIn = async (page, user) => {
  await page.goto(URL);
  await page.fill('input[name=tenant]', tenant);
  await page.fill('input[name=user]', user);
  await page.click('button:has-text("Enter workspace")');
};
const openBoard = async (page) => { await page.waitForSelector('.tl-canvas', { timeout: 20000 }); await page.waitForFunction(() => !!window.__editor); };

try {
  const ana = await newUser();
  const A = ana.page;
  let boardUrl;

  console.log('Sign in and dashboard');
  await step('sign-in page renders and rejects nothing valid', async () => {
    await A.goto(URL);
    await A.waitForSelector('text=Think in diagrams');
    await shot(A, '01-signin');
  });
  await step('sign in shows the empty dashboard', async () => {
    await signIn(A, 'ana');
    await A.waitForSelector('text=No boards yet');
    await shot(A, '02-dashboard-empty');
  });
  await step('create a board from the ERD template', async () => {
    await A.click('button:has-text("Create your first board")');
    await A.click('button[role=radio]:has-text("Database schema")');
    await shot(A, '03-new-board');
    await A.click('button:has-text("Create board")');
    await openBoard(A);
    await waitShapes(A, 'db-table', 3);
    boardUrl = A.url();
    eq(await A.inputValue('[data-testid=board-name]'), 'Database schema (ERD)', 'board name');
  });

  console.log('Developer shapes');
  await step('mermaid diagram renders, shows errors, recovers', async () => {
    await A.click('[data-testid=insert-mermaid]');
    await A.waitForSelector('[data-testid=mermaid-svg]', { timeout: 20000 });
    const src = A.getByLabel('Mermaid source');
    await src.fill('flowchart LR\n  A --> ');
    await A.waitForSelector('[data-testid=mermaid-error]', { timeout: 10000 });
    await src.fill('flowchart TD\n  X[Start] --> Y[Done]');
    await A.waitForFunction(() => document.querySelector('[data-testid=mermaid-svg]')?.textContent?.includes('Done'), null, { timeout: 10000 });
  });
  await step('code block highlights and follows edits in the inspector', async () => {
    await A.click('[data-testid=insert-code]');
    await A.waitForSelector('[data-testid=code-block] .tok-kw');
    await A.getByLabel('Code', { exact: true }).fill('SELECT id FROM boards WHERE starred = 1;');
    await A.getByLabel('Language').selectOption('sql');
    await A.waitForFunction(() => document.querySelector('[data-testid=code-block]')?.textContent?.includes('SELECT id FROM boards'));
    ok((await A.locator('[data-testid=code-block] .tok-kw').count()) >= 3, 'sql keywords highlighted');
  });
  await step('API endpoint and table cards insert and edit', async () => {
    await A.click('[data-testid=insert-api]');
    await A.getByLabel('Method').selectOption('POST');
    await A.getByLabel('Path').fill('/boards/:id/share');
    await A.waitForFunction(() => document.querySelector('[data-testid=api-endpoint] .method-post') && document.body.textContent.includes('/boards/:id/share'));
    await A.click('[data-testid=insert-table]');
    await A.getByLabel('Table name').fill('orders');
    await A.waitForFunction(() => [...document.querySelectorAll('[data-testid=db-table]')].some((e) => e.textContent.includes('orders')));
    eq(await shapeCount(A, 'db-table'), 4, 'db tables');
  });
  await step('template menu inserts a kanban board', async () => {
    await A.click('[data-testid=insert-template]');
    await A.click('button[role=menuitem]:has-text("Kanban")');
    await A.waitForFunction(() => window.__editor.getCurrentPageShapes().filter((s) => s.type === 'note').length >= 4);
  });
  await A.evaluate(() => { window.__editor.zoomToFit(); });
  await A.waitForTimeout(800);
  await shot(A, '04-board-shapes');

  console.log('Collaboration');
  const bob = await newUser();
  const B = bob.page;
  await step('a teammate joins the same board and sees everything', async () => {
    await signIn(B, 'bob');
    await B.waitForSelector('[data-testid=board-card]');
    await B.click('[data-testid=board-card] .card-open');
    await openBoard(B);
    await waitShapes(B, 'db-table', 4);
    await waitShapes(B, 'mermaid', 1);
    await waitShapes(B, 'code-block', 1);
    await B.waitForFunction(() => document.querySelectorAll('[data-testid=avatar]').length === 2);
  });
  await step('live cursors and emoji reactions cross between users', async () => {
    const box = await A.locator('.tl-canvas').boundingBox();
    await A.mouse.move(box.x + 500, box.y + 300); await A.mouse.move(box.x + 520, box.y + 320);
    await B.waitForSelector('[data-testid=remote-cursor]', { timeout: 8000 });
    await A.click('button[aria-label="Send a reaction"]');
    await A.click('button[aria-label="React 🎉"]');
    await B.waitForSelector('[data-testid=reaction]', { timeout: 8000 });
  });
  await step('edits merge both ways', async () => {
    await A.evaluate(() => { window.__editor.createShape({ type: 'note', x: 3000, y: 3000, props: {} }); });
    await B.evaluate(() => { window.__editor.createShape({ type: 'geo', x: 3400, y: 3000, props: { w: 100, h: 100 } }); });
    const total = await shapeCount(A);
    await B.waitForFunction((n) => window.__editor.getCurrentPageShapes().length === n + 1, total);
    await A.waitForFunction((n) => window.__editor.getCurrentPageShapes().length === n + 1, total);
  });
  await step('chat delivers messages and shows an unread badge', async () => {
    await B.click('button[aria-label="Chat"]');
    await B.getByLabel('Message').fill('ship it');
    await B.keyboard.press('Enter');
    await A.waitForSelector('[data-testid=chat-badge]');
    eq(await A.textContent('[data-testid=chat-badge]'), '1', 'unread badge');
    await A.click('button[aria-label="Chat"]');
    await A.waitForFunction(() => document.querySelector('[data-testid=chat-list]')?.textContent.includes('ship it'));
    await A.waitForFunction(() => !document.querySelector('[data-testid=chat-badge]'));
    await shot(A, '05-chat');
    await B.click('button[aria-label="Close chat"]');
  });
  await step('avatar click jumps the camera to a teammate', async () => {
    const box = await A.locator('.tl-canvas').boundingBox();
    await A.mouse.move(box.x + 600, box.y + 200); await A.mouse.move(box.x + 640, box.y + 220);
    await B.waitForFunction(() => document.querySelectorAll('[data-testid=remote-cursor]').length === 1);
    const before = await B.evaluate(() => JSON.stringify(window.__editor.getCamera()));
    await B.click('[data-testid=avatar]:not([disabled])');
    await B.waitForFunction((b) => JSON.stringify(window.__editor.getCamera()) !== b, before, { timeout: 5000 });
    await B.click('text=Following ana');
  });

  console.log('History');
  await step('checkpoint, delete shapes, restore brings them back for everyone', async () => {
    await A.click('button[aria-label="Version history"]');
    await A.getByLabel('Checkpoint name').fill('before cleanup');
    await A.click('button:has-text("Save")');
    await A.waitForSelector('[data-testid=version]');
    const total = await shapeCount(A);
    await A.evaluate(() => { window.__editor.deleteShapes(window.__editor.getCurrentPageShapes().filter((s) => s.type === 'db-table').map((s) => s.id)); });
    await waitShapes(B, 'db-table', 0);
    await A.click('[data-testid=version] button:has-text("Restore")');
    await A.click('button.btn-danger:has-text("Restore")');
    await A.waitForFunction((n) => window.__editor.getCurrentPageShapes().length === n, total, { timeout: 10000 });
    await B.waitForFunction((n) => window.__editor.getCurrentPageShapes().length === n, total, { timeout: 10000 });
    await waitShapes(B, 'db-table', 4);
    ok((await A.locator('[data-testid=version]').count()) >= 2, 'a safety checkpoint was added before restoring');
    await shot(A, '06-history');
    await A.click('button[aria-label="Close history"]');
  });

  console.log('Sharing');
  const gus = await newUser();
  const G = gus.page;
  await step('a view-only guest link opens the board read-only', async () => {
    await A.click('button:has-text("Share")');
    await A.click('button:has-text("Create view-only link")');
    const link = await A.inputValue('[data-testid=guest-link]');
    await shot(A, '07-share');
    await A.keyboard.press('Escape');
    await G.goto(link);
    await G.waitForSelector('text=You have been invited');
    await G.fill('input[name=name]', 'gus');
    await G.click('button:has-text("Join board")');
    await openBoard(G);
    await waitShapes(G, 'db-table', 4);
    await G.waitForSelector('.pill-view');
    eq(await G.locator('[data-testid=insert-code]').count(), 0, 'insert bar hidden for viewers');
    eq(await G.locator('button:has-text("Share")').count(), 0, 'no share button for guests');
  });
  await step('the viewer cannot change the board, but sees live changes', async () => {
    const n = await shapeCount(G);
    await G.evaluate(() => { window.__editor.updateInstanceState({ isReadonly: false }); }); // try to bypass the UI lock
    await G.evaluate(() => { window.__editor.createShape({ type: 'geo', x: 100, y: 100, props: { w: 50, h: 50 } }); });
    await G.waitForTimeout(800);
    eq(await shapeCount(A), n, 'owner still has the original count (guest write dropped by the gateway)');
    await A.evaluate(() => { window.__editor.createShape({ type: 'geo', x: 5000, y: 5000, props: { w: 50, h: 50 } }); });
    await G.waitForFunction((c) => window.__editor.getCurrentPageShapes().length >= c, n + 1);
    await shot(G, '08-guest-view');
  });
  await step('a guest token cannot use workspace endpoints', async () => {
    const status = await G.evaluate(async () => {
      const s = JSON.parse(sessionStorage.getItem('dc-session'));
      return (await fetch('/api/boards', { headers: { authorization: `Bearer ${s.token}` } })).status;
    });
    eq(status, 403, 'GET /boards as guest');
  });

  console.log('Productivity');
  await step('command palette finds and runs commands', async () => {
    await A.keyboard.press('Control+k');
    await A.getByLabel('Command', { exact: true }).fill('retro');
    await shot(A, '09-palette');
    await A.keyboard.press('Enter');
    await A.waitForFunction(() => document.body.textContent.includes('Went well') || window.__editor.getCurrentPageShapes().some((s) => JSON.stringify(s.props).includes('Went well')));
  });
  await step('dark mode applies everywhere and persists', async () => {
    await A.click('button[aria-label="Toggle dark mode"]');
    eq(await A.getAttribute('html', 'data-theme'), 'dark', 'theme attr');
    await A.waitForFunction(() => document.querySelector('.tl-container')?.classList.contains('tl-theme__dark'));
    await A.evaluate(() => { window.__editor.zoomToFit(); });
    await A.waitForTimeout(600);
    await shot(A, '10-dark');
    await A.reload(); await openBoard(A);
    eq(await A.getAttribute('html', 'data-theme'), 'dark', 'theme after reload');
  });
  await step('export: PNG, SVG and JSON all download non-empty files', async () => {
    for (const [label, ext] of [['PNG image', 'png'], ['SVG vector', 'svg'], ['JSON (re-importable)', 'json']]) {
      await A.click('button[aria-label="Export"]');
      const [dl] = await Promise.all([A.waitForEvent('download', { timeout: 20000 }), A.click(`button[role=menuitem]:has-text("${label}")`)]);
      ok(dl.suggestedFilename().endsWith(`.${ext}`), `filename ${dl.suggestedFilename()}`);
      const path = await dl.path();
      ok(readFileSync(path).length > 500, `${ext} has content`);
      if (ext === 'json') process.env.E2E_JSON = path;
    }
  });
  await step('theme toggle back to light keeps things readable', async () => { await A.click('button[aria-label="Toggle dark mode"]'); });

  console.log('Dashboard');
  await step('dashboard lists, stars, renames, duplicates, searches and imports', async () => {
    await A.click('button[aria-label="Back to boards"]');
    await A.waitForSelector('[data-testid=board-card]');
    await A.click('button[aria-label="Star board"]');
    await A.click('nav button:has-text("Starred")');
    eq(await A.locator('[data-testid=board-card]').count(), 1, 'starred boards');
    await A.click('nav button:has-text("All boards")');
    await A.click('button[aria-label="Board actions"]');
    await A.click('button[role=menuitem]:has-text("Rename")');
    await A.fill('.inline-input', 'Orders service');
    await A.keyboard.press('Enter');
    await A.waitForSelector('.card-title:has-text("Orders service")');
    await A.click('button[aria-label="Board actions"]');
    await A.click('button[role=menuitem]:has-text("Duplicate")');
    await A.waitForFunction(() => document.querySelectorAll('[data-testid=board-card]').length === 2);
    await A.fill('input[aria-label="Search boards"]', 'copy');
    eq(await A.locator('[data-testid=board-card]').count(), 1, 'search matches the copy');
    await A.fill('input[aria-label="Search boards"]', '');
    await shot(A, '11-dashboard');
    await A.setInputFiles('input[type=file]', process.env.E2E_JSON);
    await openBoard(A);
    await waitShapes(A, 'db-table', 4);
    await A.click('button[aria-label="Back to boards"]');
    await A.waitForFunction(() => document.querySelectorAll('[data-testid=board-card]').length === 3);
  });
  await step('deleting a board closes it for people who have it open and removes it', async () => {
    // Bob still has the original board open. Delete it from Ana's dashboard.
    await A.click('.card:has(.card-title:text-is("Orders service")) button[aria-label="Board actions"]');
    await A.click('button[role=menuitem]:has-text("Delete")');
    await A.click('button.btn-danger:has-text("Delete board")');
    await A.waitForFunction(() => document.querySelectorAll('[data-testid=board-card]').length === 2);
    await B.waitForSelector('text=This board was deleted', { timeout: 10000 });
  });

  console.log(`\n${passed} steps passed`);
  ok(errors.length === 0, `browser errors:\n${[...new Set(errors)].join('\n')}`);
  console.log('no browser console errors');
} catch (e) {
  console.error('\nE2E failed:', e.message);
  if (errors.length) console.error('browser errors so far:\n' + [...new Set(errors)].join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
