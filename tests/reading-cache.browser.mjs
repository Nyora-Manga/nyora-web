// The reading pipeline end to end in a real browser, against fixtures: a chapter read once
// reopens with the network blocked, a preloaded next chapter opens without the network, and
// History and Continue reading show covers that need the source's Referer or a lookup.
// Run after npm run build with Playwright installed.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { markChangelogSeen } from './app-version.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const project = resolve(import.meta.dirname, '..');
const evidence = resolve(project, 'test-results/reading-cache');
await mkdir(evidence, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const root = resolve(project, 'dist');
const server = createServer(async (req, res) => {
  try {
    const name = new URL(req.url, 'http://localhost').pathname;
    const path = resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!path.startsWith(root + '/')) throw Error('path');
    const bytes = await readFile(path);
    res.setHeader('content-type', types[extname(path)] || 'application/octet-stream');
    res.end(bytes);
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

const png = await readFile(resolve(project, 'web/icon.png'));
const SOURCE = 'data:fixture0';
const MANGA = 'https://site.fixture/manga/hole';
const chapters = Array.from({ length: 5 }, (_, i) => ({ id: 'c' + i, url: `https://site.fixture/manga/hole/ch-${i}`, title: `Chapter ${i}`, number: i }));
const manga = { id: 'hole', title: 'The Hole is Open', url: MANGA, publicUrl: MANGA, coverUrl: 'https://covers.fixture/hole.jpg', source: { name: SOURCE } };
const other = { id: 'lost', title: 'Lost Cover', url: 'https://site.fixture/manga/lost', publicUrl: 'https://site.fixture/manga/lost', coverUrl: '', source: { name: SOURCE } };
const pagesFor = (chapterUrl) => Array.from({ length: 4 }, (_, i) => ({ url: `https://cdn.fixture/${encodeURIComponent(chapterUrl)}/${i}.png?sig=${Date.now()}` }));

// Library as a synced device would hold it: the source keeps only its name.
const library = { favourites: {}, history: {
  hole: { manga, sourceId: SOURCE, chapterUrl: chapters[1].url, chapterId: chapters[1].url, chapterTitle: 'Chapter 1', page: 17, total: 65, percent: 18 / 65, updatedAt: Date.now() },
  lost: { manga: other, sourceId: SOURCE, chapterUrl: other.url + '/ch-0', chapterId: other.url + '/ch-0', chapterTitle: 'Chapter 0', page: 0, total: 10, percent: 0.1, updatedAt: Date.now() - 1000 },
} };

const browser = await chromium.launch({ headless: true, channel: process.env.CHROMIUM_CHANNEL || 'chrome' });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript((data) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('nyora.web.onboarded.v1', '1');
    localStorage.setItem('nyora.prefs', JSON.stringify({ reduceMotion: true, reader: { mode: 'WEBTOON', preloadChapters: 1 } }));
    localStorage.setItem('nyora.library.v1', JSON.stringify(data));
  }, library);
  await markChangelogSeen(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));

  let blocked = false;
  const proxied = [];
  await page.route('https://**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (blocked) return route.abort('internetdisconnected');
    const cors = { 'access-control-allow-origin': '*' };
    if (url.pathname === '/app/session') return route.fulfill({ json: { token: 'test-ticket', expiresIn: 300 }, headers: cors });
    if (url.pathname.includes('/sources/catalog')) return route.fulfill({ json: { entries: [{ id: SOURCE, name: 'Fixture', lang: 'en', isInstalled: true }] }, headers: cors });
    if (/\/(manga|sources)\/details/.test(url.pathname)) {
      const wanted = url.searchParams.get('url');
      const found = wanted === other.url ? { ...other, coverUrl: 'https://covers.fixture/lost-found.jpg' } : manga;
      return route.fulfill({ json: { manga: found, chapters }, headers: cors });
    }
    if (/\/(manga|sources)\/pages/.test(url.pathname)) return route.fulfill({ json: { pages: pagesFor(url.searchParams.get('url')) }, headers: cors });
    if (url.pathname === '/image') {
      const target = url.searchParams.get('u') || '';
      proxied.push(target);
      // The cover CDN only answers with the source site's Referer, like a hotlink-protected one.
      if (target.startsWith('https://covers.fixture/') && !url.searchParams.getAll('h').includes('Referer:https://site.fixture/')) {
        return route.fulfill({ status: 502, body: 'refused', headers: cors });
      }
      return route.fulfill({ contentType: 'image/png', body: png, headers: cors });
    }
    // CDNs refuse cross-origin reads and hotlinks: everything goes through the proxy.
    if (url.hostname.endsWith('.fixture')) return route.fulfill({ status: 403, body: 'hotlink' });
    return route.abort();
  });
  const settle = () => page.locator('#splash').waitFor({ state: 'detached' });

  // ── History and Continue reading show covers ──────────────────────────────
  await page.goto(base + '/#/history');
  await settle();
  const thumb = (title) => page.locator('.row-item').filter({ hasText: title }).locator('img.thumb');
  await page.waitForFunction(() => [...document.querySelectorAll('.row-item img.thumb')].filter((img) => img.naturalWidth > 0).length === 2, null, { timeout: 20000 });
  assert.equal(await page.locator('.row-item .thumb-fallback').count(), 0, 'no history row is left with a placeholder');
  assert.ok(await thumb('The Hole is Open').evaluate((img) => img.src.startsWith('blob:')), 'the cover came through the reading cache');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('nyora.library.v1')).history.lost.manga.coverUrl);
  assert.equal(stored, 'https://covers.fixture/lost-found.jpg', 'a missing cover was looked up and written back');
  await page.screenshot({ path: resolve(evidence, 'history-covers.png') });

  await page.goto(base + '/#/library');
  await page.waitForFunction(() => document.querySelector('.library-resume-art img')?.naturalWidth > 0);
  await page.locator('.library-resume').screenshot({ path: resolve(evidence, 'continue-reading.png') });

  // ── Settings: Preload next chapters ─────────────────────────────────────────
  await page.goto(base + '/#/settings?s=reader');
  const preloadRow = page.locator('.setting-row, .row').filter({ hasText: 'Preload next chapters' }).first();
  await preloadRow.waitFor();
  for (const label of ['Off', '1', '3', '5', '10']) assert.ok(await preloadRow.getByText(label, { exact: true }).count(), `offers ${label}`);
  await page.screenshot({ path: resolve(evidence, 'settings-reader.png') });

  // ── Read chapter 1; chapter 2 preloads behind it ─────────────────────────────
  const reader = (chapter) => `${base}/#/reader?sid=${encodeURIComponent(SOURCE)}&url=${encodeURIComponent(MANGA)}&chapterUrl=${encodeURIComponent(chapter.url)}`;
  const pagesShown = () => page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.reader.webtoon img.reader-page')];
    return imgs.length > 0 && imgs.some((img) => img.naturalWidth > 0 && img.src.startsWith('blob:'));
  });
  await page.goto(reader(chapters[1]));
  await pagesShown();
  const preloaded = () => proxied.filter((u) => u.includes(encodeURIComponent(chapters[2].url))).length;
  for (let waited = 0; preloaded() < 4; waited += 100) {
    if (waited > 15000) throw new Error(`chapter 2 preloaded ${preloaded()} of 4 pages`);
    await page.waitForTimeout(100);
  }
  // Preload stops at the setting: chapter 3 was not fetched.
  assert.equal(proxied.filter((u) => u.includes(encodeURIComponent(chapters[3].url))).length, 0);
  assert.equal(await page.locator('.reader-page-broken').count(), 0);

  // ── Network gone: the next chapter opens from the preload ───────────────────
  blocked = true;
  await page.getByRole('button', { name: 'Next chapter (n)' }).first().click();
  await page.waitForFunction(() => location.hash.includes(encodeURIComponent('ch-2')));
  await pagesShown();
  assert.equal(await page.locator('.reader-page-broken').count(), 0, 'no preloaded page failed offline');

  // ── Leave, and reopen chapter 1 still offline ───────────────────────────────
  await page.goto(base + '/#/library');
  await page.goto(reader(chapters[1]));
  await pagesShown();
  assert.equal(await page.locator('.reader-page-broken').count(), 0, 'a chapter read before reopens offline');
  await page.screenshot({ path: resolve(evidence, 'reader-offline.png') });

  assert.deepEqual(errors, []);
  console.log('PASS: history and resume covers, preload setting, offline reopen, preloaded next chapter.');
  console.log('Screenshots: ' + evidence);
} finally {
  await browser.close();
  server.close();
}
