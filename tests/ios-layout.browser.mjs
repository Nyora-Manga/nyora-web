import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';
import { markChangelogSeen } from './app-version.mjs';

const root = resolve(import.meta.dirname, '..');
const engine = process.env.IOS_BROWSER || 'chromium';
const evidence = resolve(root, 'test-results/ios-glass', engine);
await mkdir(evidence, { recursive: true });
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = resolve(root, 'dist', '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(resolve(root, 'dist') + '/')) throw Error('Invalid path');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await (engine === 'webkit' ? webkit : chromium).launch({ headless: true, ...(engine === 'chromium' ? { channel: 'chrome' } : {}) });
const catalogue = JSON.parse(await readFile(resolve(root, 'data/series.json'), 'utf8')).series.slice(0, 10);
const sources = Array.from({ length: 18 }, (_, i) => ({ id: 'data:fixture' + i, name: 'Source ' + (i + 1), lang: 'en', isInstalled: true }));
const manga = { id: 'fixture-manga', title: catalogue[0].title, url: 'https://example.org/manga', source: { name: sources[0].id }, chapters: Array.from({ length: 30 }, (_, i) => ({ id: 'chapter-' + i, url: 'https://example.org/chapter/' + i, title: 'Chapter ' + i, number: i })) };
const books = catalogue.map((entry, i) => ({ ...manga, id: 'book-' + i, title: entry.title, coverUrl: entry.cover, url: 'https://example.org/manga/' + i }));
const items = catalogue.map(entry => ({ id: entry.id, title: { english: entry.title, romaji: entry.title }, coverImage: { large: entry.cover }, description: entry.description, genres: entry.genres, averageScore: 85, format: 'MANGA', countryOfOrigin: 'JP', status: entry.status }));
const errors = [];

async function contextFor(device = 'phone') {
  const context = await browser.newContext({
    viewport: { width: device === 'ipad' ? 834 : 390, height: device === 'ipad' ? 1194 : 844 },
    hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'reduce',
    userAgent: device === 'ipad'
      ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15'
      : 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1',
  });
  await context.addInitScript(({ books, items, device }) => {
    if (device === 'ipad') {
      Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    }
    localStorage.setItem('nyora.web.onboarded.v1', '1');
    if (!localStorage.getItem('nyora.prefs')) localStorage.setItem('nyora.prefs', JSON.stringify({ appearance: 'LIGHT', reduceMotion: true }));
    localStorage.setItem('nyora.discover.feed.v2', JSON.stringify({ at: Date.now(), feed: { trending: items, manhwa: items, manga: items, manhua: [], action: [], romance: [], fantasy: [] } }));
    localStorage.setItem('nyora.library.v1', JSON.stringify({ favourites: Object.fromEntries(books.map(manga => [manga.id, { manga, addedAt: 1 }])), history: {} }));
  }, { books, items, device });
  await markChangelogSeen(context);
  await context.route('https://**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/app/session') return route.fulfill({ json: { token: 'fixture-ticket', expiresIn: 300 } });
    if (url.pathname.includes('/sources/catalog')) return route.fulfill({ json: { entries: sources } });
    if (url.pathname.includes('/sources/filters')) return route.fulfill({ json: { filters: [], tags: [{ key: 'action', title: 'Action' }], tagsExclusion: true, searchWithFilters: true } });
    if (url.pathname.includes('/manga/pages')) return route.fulfill({ json: { pages: [{ url: origin + '/icon.png' }] } });
    if (url.pathname.includes('/manga/details')) return route.fulfill({ json: { manga, chapters: manga.chapters } });
    if (/\/sources\/(popular|latest|search)/.test(url.pathname)) return route.fulfill({ json: { entries: books, hasNextPage: false } });
    if (url.pathname === '/image') return route.fulfill({ contentType: 'image/png', body: await readFile(resolve(root, 'web/icon.png')) });
    return route.abort();
  });
  return context;
}

async function open(page, route) {
  await page.goto(origin + '/#/' + route);
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.waitForFunction(name => document.body.dataset.route === name, route.split('?')[0]);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.locator('html').getAttribute('data-ui-layout'), 'IOS_GLASS');
}
async function fits(page, label) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label + ' overflows horizontally');
}
const glassStyle = page => page.locator('.tabbar-pill').evaluate(el => {
  const style = getComputedStyle(el);
  return { blur: style.backdropFilter || style.webkitBackdropFilter, background: style.backgroundColor, radius: style.borderRadius };
});

try {
  const context = await contextFor();
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  for (const width of [320, 390, 760]) {
    await page.setViewportSize({ width, height: 844 });
    for (const route of ['discover', 'library', 'explore', 'settings', 'settings?s=appearance']) {
      await open(page, route);
      await fits(page, `${width} ${route}`);
      assert.equal(await page.locator('#tabbar a').count(), 5);
      assert(await page.locator('#tabbar').isVisible());
      const dock = await page.locator('.tabbar-pill').boundingBox();
      assert(dock.x >= 0 && dock.x + dock.width <= width && dock.y + dock.height < 844, 'Dock floats within the safe viewport');
      for (const tab of await page.locator('#tabbar a').all()) {
        const box = await tab.boundingBox();
        assert(box.width >= 44 && box.height >= 44, 'Tabs have 44px touch targets');
      }
      await page.screenshot({ path: resolve(evidence, `${width}-${route.replace(/[^a-z]/g, '-')}.png`) });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'discover');
  assert.match((await glassStyle(page)).blur, /blur/);
  await page.locator('#view').evaluate(el => { el.scrollTop = 350; });
  await page.locator('#topbar.ios-scrolled .ios-route-title').waitFor({ state: 'visible' });
  await page.screenshot({ path: resolve(evidence, '390-discover-scrolled.png') });
  await page.locator('#tabbar [data-tab="library"]').click();
  await page.waitForURL(/#\/library/);
  await page.locator('#tabbar [data-tab="library"][aria-current="page"]').waitFor();
  assert.equal(await page.locator('#tabbar [aria-current="page"]').getAttribute('data-tab'), 'library');
  await page.locator('#navToggle').click();
  await page.locator('#sidebar [data-route="downloads"]').click();
  await page.waitForURL(/downloads/);
  await page.waitForFunction(() => document.body.dataset.route === 'downloads');
  assert(!await page.locator('body').evaluate(el => el.classList.contains('nav-open')));
  await page.locator('#mobileSearch').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mobileSearchInput');
  assert(await page.locator('.main').evaluate(el => el.inert), 'Search blocks background controls');
  assert((await page.locator('#mobileSearchInput').boundingBox()).height >= 44, 'Search field has room to type');
  await page.keyboard.press('Tab');
  assert(await page.locator('.mobile-search-close').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mobileSearchInput', 'Focus stays inside search');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mobileSearch', 'Escape restores the search trigger');
  assert(!await page.locator('.main').evaluate(el => el.inert));
  await page.locator('#mobileSearch').click();
  await page.locator('.mobile-search-close').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'mobileSearch');
  await page.locator('#mobileSearch').click();
  await page.locator('#mobileSearchInput').fill('One Piece');
  await page.screenshot({ path: resolve(evidence, '390-search-open.png') });
  assert(!await page.locator('#tabbar').isVisible(), 'Search keyboard does not compete with the dock');
  await page.locator('#mobileSearchInput').press('Enter');
  await page.waitForURL(/q=One\+Piece|q=One%20Piece/);
  await page.locator('.search-results .card').first().waitFor();
  await fits(page, 'Search');
  assert(!await page.locator('.main').evaluate(el => el.inert), 'Submitting releases background controls');
  await page.screenshot({ path: resolve(evidence, '390-search-results.png') });
  await page.locator('#mobileSearch').click();
  assert.equal(await page.locator('#mobileSearchInput').inputValue(), 'One Piece');
  await page.evaluate(() => { location.hash = '#/library'; });
  await page.waitForFunction(() => !document.body.classList.contains('search-open'));
  assert(!await page.locator('.main').evaluate(el => el.inert), 'Navigation closes search');
  await page.locator('#mobileSearch').click();
  await page.setViewportSize({ width: 834, height: 844 });
  await page.waitForFunction(() => !document.body.classList.contains('search-open'));
  assert(!await page.locator('.main').evaluate(el => el.inert), 'Changing to the wide layout closes search');
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'explore?source=data%3Afixture0');
  await page.getByRole('button', { name: /^Filter & sort/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await page.locator('.modal-backdrop.open').waitFor();
  assert.equal(await dialog.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(249, 249, 251)', 'Filter sheet stays legible over cover art');
  const sheet = await dialog.boundingBox();
  assert(sheet.x >= 0 && sheet.x + sheet.width <= 390 && sheet.y >= 0 && sheet.y + sheet.height <= 844, 'Filter sheet fits the phone');
  await page.screenshot({ path: resolve(evidence, '390-filter-sheet.png') });
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await open(page, 'details?sid=data%3Afixture0&url=https%3A%2F%2Fexample.org%2Fmanga');
  await page.locator('.d2-back').waitFor({ state: 'visible' });
  assert(!await page.locator('#topbar').isVisible(), 'Details retain their own back navigation');
  await page.screenshot({ path: resolve(evidence, '390-details.png') });
  await open(page, 'settings?s=appearance');
  await page.getByRole('button', { name: 'Standard', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('data-ui-layout'), 'STANDARD');
  await page.reload();
  await page.getByRole('button', { name: 'Glass', exact: true }).click();
  await page.reload();
  await page.locator('#splash').waitFor({ state: 'detached' });
  assert.equal(await page.locator('html').getAttribute('data-ui-layout'), 'IOS_GLASS');
  await page.getByRole('button', { name: 'Automatic', exact: true }).click();
  const blurToggle = page.locator('.setting-row').filter({ hasText: 'Background blur effects' }).locator('.switch');
  await blurToggle.click();
  assert.equal((await glassStyle(page)).blur, 'none');
  assert(!/rgba/.test((await glassStyle(page)).background), 'Blur off uses an opaque surface');
  await blurToggle.click();
  await page.emulateMedia({ contrast: 'more' });
  assert.equal((await glassStyle(page)).blur, 'none');
  await page.emulateMedia({ contrast: 'no-preference' });
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  for (const route of ['discover', 'library', 'settings']) {
    await open(page, route);
    await page.screenshot({ path: resolve(evidence, '390-dark-' + route + '.png') });
    if (route === 'discover') {
      await page.locator('#mobileSearch').click();
      await page.screenshot({ path: resolve(evidence, '390-dark-search-open.png') });
      await page.keyboard.press('Escape');
    }
  }
  await open(page, 'reader?sid=data%3Afixture0&url=https%3A%2F%2Fexample.org%2Fmanga&chapterUrl=https%3A%2F%2Fexample.org%2Fchapter%2F0');
  await page.locator('.reader-view').waitFor();
  assert(!await page.locator('#tabbar').isVisible());
  assert(!await page.locator('#topbar').isVisible());
  assert.equal(await page.locator('#view').evaluate(el => getComputedStyle(el).padding), '0px');
  await page.screenshot({ path: resolve(evidence, '390-reader.png') });
  await open(page, 'library');
  assert(await page.locator('#tabbar').isVisible());
  await context.close();

  const tablet = await contextFor('ipad');
  const ipad = await tablet.newPage();
  ipad.on('pageerror', error => errors.push(error.message));
  for (const width of [834, 1194]) {
    await ipad.setViewportSize({ width, height: 1000 });
    for (const route of ['library', 'discover', 'explore', 'settings?s=appearance']) {
      await open(ipad, route);
      assert(await ipad.locator('#sidebar').isVisible());
      assert(!await ipad.locator('#tabbar').isVisible());
      await fits(ipad, 'iPad ' + route);
      await ipad.screenshot({ path: resolve(evidence, `ipad-${width}-${route.replace(/[^a-z]/g, '-')}.png`) });
    }
  }
  await open(ipad, 'library');
  const searchTrigger = ipad.getByRole('button', { name: 'Search manga or actions' });
  await searchTrigger.click();
  await ipad.locator('.desktop-command-input').fill('zzzxqv');
  assert.equal(await ipad.locator('.desktop-command-option').count(), 0);
  await ipad.screenshot({ path: resolve(evidence, 'ipad-search-open.png') });
  await ipad.keyboard.press('Enter');
  await ipad.waitForURL(/#\/search\?q=zzzxqv/);
  await ipad.waitForFunction(() => document.getElementById('searchInput').value === 'zzzxqv');
  await ipad.screenshot({ path: resolve(evidence, 'ipad-search-results.png') });
  await open(ipad, 'library');
  await searchTrigger.click();
  await ipad.keyboard.press('Escape');
  await ipad.locator('.desktop-command-dialog').waitFor({ state: 'detached' });
  assert(await searchTrigger.evaluate(el => el === document.activeElement), 'Wide search restores focus');
  await ipad.setViewportSize({ width: 600, height: 1000 });
  await ipad.locator('#tabbar').waitFor({ state: 'visible' });
  assert.equal(await ipad.locator('.ios-route-title').count(), 1);
  await tablet.close();
  assert.deepEqual(errors, [], 'No browser exceptions');
  console.log(`PASS (${engine}): iPhone/iPad detection, layouts, dock, navigation, search, persistence, contrast, blur, reader and screenshots.`);
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
}
