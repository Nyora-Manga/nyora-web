import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';
import { markChangelogSeen } from './app-version.mjs';

const root = resolve(import.meta.dirname, '..');
const engine = process.env.IOS_BROWSER || 'chromium';
const evidence = resolve(root, 'test-results/source-filters', engine);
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
let recovered = false;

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
    if (url.pathname.includes('/sources/filters')) return route.fulfill({json:{filters:[{name:'Sort',values:['ALPHABETICAL','ALPHABETICAL_DESC']}], tagsUnavailable:!recovered, tags:recovered?[{key:'action',title:'Action'}]:[],multipleTags:true,tagsExclusion:true,searchWithFilters:true}});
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
try {
 for(const device of ['phone','ipad']){
  recovered=false;
  const context=await contextFor(device),page=await context.newPage();page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await open(page,'explore?source=data%3Afixture0');
  await page.getByRole('button',{name:'Filter & sort',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Filter & sort'});
  await dialog.getByRole('status').filter({hasText:'Genres could not be loaded'}).waitFor();
  await dialog.getByLabel('Sort by',{exact:true}).selectOption('ALPHABETICAL_DESC');
  recovered=true;
  await dialog.getByRole('button',{name:'Retry genres',exact:true}).click();
  await dialog.getByRole('button',{name:'Include Action',exact:true}).click();
  assert.equal(await dialog.getByLabel('Sort by',{exact:true}).inputValue(),'ALPHABETICAL_DESC');
  const request=page.waitForRequest(r=>r.url().includes('/sources/search'));
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  const filters=JSON.parse(new URL((await request).url()).searchParams.get('f'));
  assert(filters.some(f=>f.name==='Sort'&&f.value==='ALPHABETICAL_DESC'));
  assert(filters.some(f=>f.name==='Tags'&&f.value==='action'));
  await page.locator('.browse-filter-summary').waitFor();
  await context.close();
 }
 assert.deepEqual(errors,[]);
 console.log(`PASS (${engine}): source sort and genre selection, partial failure, retry and preserved draft on phone/tablet.`);
}finally{await browser.close();await new Promise(done=>server.close(done));}
