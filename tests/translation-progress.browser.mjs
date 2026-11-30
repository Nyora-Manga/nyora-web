import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { markChangelogSeen } from './app-version.mjs';

const base = process.env.NYORA_TEST_URL || 'http://127.0.0.1:3000';
const engine = process.env.IOS_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const browser = await (engine === 'webkit' ? webkit : chromium).launch({ ...(engine === 'chromium' ? { channel: 'chrome' } : {}) });
await mkdir('test-results/translation-progress', { recursive: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    localStorage.setItem('nyora.web.onboarded.v1', '1');
    localStorage.setItem('nyora.prefs', JSON.stringify({ interfaceLayout: 'IOS_GLASS', experimental: true, reduceMotion: true,
      reader: { mode: 'WEBTOON', translate: false, translateFrom: 'ja', translateTo: 'en' } }));
    const NativeWorker = window.Worker;
    window.__tlWorkers = [];
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); if (String(args[0]).includes('tl-worker')) window.__tlWorkers.push(this); }
    };
  });
  await markChangelogSeen(context);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const pageBytes = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 1100;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0, 0, 400, 1100);
    ctx.fillStyle = 'white'; ctx.fillRect(20, 140, 360, 420); ctx.strokeStyle = '#222'; ctx.lineWidth = 3; ctx.strokeRect(20, 140, 360, 420);
    return new Promise(resolve => canvas.toBlob(async blob => resolve([...new Uint8Array(await blob.arrayBuffer())])));
  }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const manga = { id: 'progress-fixture', title: 'Translation preview', url: 'https://fixture.test/manga', source: { name: 'data:fixture' } };
  const chapters = [{ id: 'one', url: 'https://fixture.test/chapter/1', title: 'Chapter 1', number: 1 }];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/app/session')) return route.fulfill({ json: { token: 'fixture', expiresIn: 300 } });
    if (path.endsWith('/sources/catalog')) return route.fulfill({ json: { entries: [{ id: 'data:fixture', name: 'Fixture', lang: 'ja' }] } });
    if (path.endsWith('/manga/details')) return route.fulfill({ json: { manga, chapters } });
    if (path.endsWith('/manga/pages')) return route.fulfill({ json: { pages: [{ url: base + '/test-page.png' }] } });
    if (path.endsWith('/image')) return route.fulfill({ contentType: 'image/png', body: pageBytes });
    return route.abort();
  });
  await page.route('**/test-page.png', route => route.fulfill({ contentType: 'image/png', body: pageBytes }));
  await page.route('**/core/translate/tl-worker.js*', route => route.fulfill({ contentType: 'text/javascript', body: `
    let id;
    onmessage=({data:m})=>{
      if(m.type==='init')postMessage({type:'progress',stage:'download',label:'Downloading bubble detector',pct:25,loaded:1048576,total:4194304});
      if(m.type==='test-ready')postMessage({type:'ready'});
      if(m.type==='page'){id=m.id;m.bitmap.close();postMessage({type:'progress',stage:'download',label:'Downloading Japanese OCR model (1/2)',pct:50,loaded:41943040,total:83886080});}
      if(m.type==='test-read')postMessage({type:'page-progress',id,done:1,total:2,boxes:[]});
      if(m.type==='test-done')postMessage({type:'page-result',id,blocks:[]});
      if(m.type==='test-error')postMessage({type:'init-error',error:'OCR model download stalled. Check your connection and enable translation to retry.'});
    };` }));
  await page.goto(base + '/#/reader?sid=data%3Afixture&url=' + encodeURIComponent(manga.url) + '&chapterUrl=' + encodeURIComponent(chapters[0].url));
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('img.reader-page')?.naturalHeight === 1100);
  async function toggle() {
    if (await page.locator('.reader-view.controls-hidden').count()) await page.locator('img.reader-page').first().click({ position: { x: 100, y: 180 } });
    await page.locator('.reader-bar.top').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByText('Translate pages (beta)', { exact: true }).locator('..').locator('.switch').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
  }
  const send = type => page.evaluate(type => window.__tlWorkers.at(-1).postMessage({ type }), type);
  await toggle();
  await page.locator('.tl-progress-label').filter({ hasText: 'Downloading bubble detector' }).waitFor();
  assert.match(await page.locator('.tl-progress-detail').textContent(), /25%.*1.0 MB \/ 4.0 MB/);
  assert.equal(await page.locator('.tl-progress-meter').evaluate(el => el.value), 25);
  await send('test-ready');
  await page.locator('.tl-progress-label').filter({ hasText: 'Japanese OCR model' }).waitFor();
  assert.match(await page.locator('.tl-progress-detail').textContent(), /50%.*40.0 MB \/ 80.0 MB/);
  const pill = await page.locator('.tl-progress').boundingBox();
  assert(pill.width > 0 && pill.x >= 0 && pill.x + pill.width <= 390, 'Download status fits the reader');
  await page.screenshot({ path: `test-results/translation-progress/${engine}-download.png` });
  await send('test-read');
  await page.locator('.tl-progress-label').filter({ hasText: 'Reading text 1/2' }).waitFor();
  assert(!await page.locator('.tl-progress-meter').isVisible());
  await send('test-done');
  await page.locator('.tl-progress').waitFor({ state: 'detached' });
  await toggle(); // Stop the completed worker and clear its page cache.
  await toggle();
  await page.locator('.tl-progress[data-stage="download"]').waitFor();
  await send('test-error');
  await page.locator('.tl-progress').waitFor({ state: 'detached' });
  await page.getByText(/Translation paused:.*download stalled/).waitFor();
  await toggle(); // An explicit retry starts a fresh worker.
  await page.locator('.tl-progress[data-stage="download"]').waitFor();
  await toggle(); // Turning translation off removes download status immediately.
  assert.equal(await page.locator('.tl-progress').count(), 0);
  assert.deepEqual(errors, []);
  console.log(`PASS (${engine}): reader download name, percentage, size, OCR transition, failure, retry and cancellation.`);
} finally { await browser.close(); }
