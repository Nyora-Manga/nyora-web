import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { markChangelogSeen } from './app-version.mjs';

const base = process.env.NYORA_TEST_URL || 'http://127.0.0.1:3000';
const engine = process.env.IOS_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const browser = await (engine === 'webkit' ? webkit : chromium).launch({ ...(engine === 'chromium' ? { channel: 'chrome' } : {}) });
await mkdir('test-results/reader-speech', { recursive: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    localStorage.setItem('nyora.web.onboarded.v1', '1');
    localStorage.setItem('nyora.prefs', JSON.stringify({ interfaceLayout: 'IOS_GLASS', experimental: true, reduceMotion: true,
      reader: { mode: 'WEBTOON', translate: false, translateFrom: 'en', translateTo: 'en' } }));
    const listeners = new Set();
    window.__speech = { spoken: [], cancelled: 0,
      getVoices: () => [{ name: 'English test voice', voiceURI: 'en-test', lang: 'en-US', default: true }],
      speak(u) { this.spoken.push(u); this.current = u; u.onstart?.(); },
      cancel() { this.cancelled++; this.current = null; }, pause() {}, resume() {},
      addEventListener(type, fn) { listeners.add(fn); }, removeEventListener(type, fn) { listeners.delete(fn); },
      finish() { const u = this.current; this.current = null; u?.onend(); },
    };
    Object.defineProperty(window, 'speechSynthesis', { value: window.__speech });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    const NativeWorker = window.Worker;
    window.__tlWorkers = [];
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); if (String(args[0]).includes('tl-worker')) window.__tlWorkers.push(this); }
      postMessage(message, ...args) {
        if (message.type === 'page' && window.__holdOcr) { window.__heldOcr = () => super.postMessage(message, ...args); return; }
        super.postMessage(message, ...args);
      }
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
    if (path.endsWith('/sources/catalog')) return route.fulfill({ json: { entries: [{ id: 'data:fixture', name: 'Fixture', lang: 'en' }] } });
    if (path.endsWith('/manga/details')) return route.fulfill({ json: { manga, chapters } });
    if (path.endsWith('/manga/pages')) return route.fulfill({ json: { pages: [{ url: base + '/test-page.png' }, { url: base + '/test-page-two.png' }] } });
    if (path.endsWith('/image')) return route.fulfill({ contentType: 'image/png', body: pageBytes });
    return route.abort();
  });
  await page.route('**/test-page*.png', route => route.fulfill({ contentType: 'image/png', body: pageBytes }));
  await page.route('**/core/translate/tl-worker.js*', route => route.fulfill({ contentType: 'text/javascript', body: `
    onmessage=({data:m})=>{
      if(m.type==='init')postMessage({type:'ready'});
      if(m.type==='page'){m.bitmap.close();postMessage({type:'page-result',id:m.id,blocks:[
        {text:'Original first bubble.',x:30,y:160,w:150,h:100,bg:'rgb(255,255,255)'},
        {text:'Original second bubble.',x:210,y:165,w:150,h:100,bg:'rgb(255,255,255)'}
      ]});}
    };` }));
  await page.route('https://translate.googleapis.com/**', route => route.fulfill({ json: [[["Translated first bubble.\n\n\n|||\n\n\nTranslated second bubble."]]] }));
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
  if (await page.locator('.reader-view.controls-hidden').count()) await page.locator('img.reader-page').first().click({ position: { x: 100, y: 400 } });
  await page.getByRole('button', { name: 'Read aloud', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Prepare page', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.speech-line').length === 2);
  assert.equal(await page.evaluate(() => __speech.spoken.length), 0, 'Preparation never autoplays');
  await dialog.getByRole('combobox', { name: 'Speech speed' }).selectOption('1.5');
  await dialog.getByRole('combobox', { name: 'Voice', exact: true }).selectOption('en-test');
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  assert.equal(await page.evaluate(() => __speech.current.text), 'Original first bubble.');
  assert.equal(await page.evaluate(() => __speech.current.rate), 1.5);
  assert.equal(await page.evaluate(() => __speech.current.voice.voiceURI), 'en-test');
  assert.equal(await page.locator('.reader-speech-highlight').count(), 1);
  await dialog.getByRole('button', { name: 'Pause', exact: true }).click();
  await dialog.getByRole('button', { name: 'Resume', exact: true }).click();
  await dialog.getByRole('button', { name: 'Next bubble', exact: true }).click();
  await page.waitForFunction(() => __speech.current?.text === 'Original second bubble.');
  assert.equal(await page.evaluate(() => __speech.current.text), 'Original second bubble.');
  await page.evaluate(() => __speech.finish());
  await page.waitForFunction(() => document.querySelector('.reader-counter')?.textContent.startsWith('2 /'));
  await page.waitForFunction(() => __speech.current?.text === 'Original first bubble.');
  await dialog.getByRole('checkbox', { name: 'Continue through this chapter' }).uncheck();
  await page.evaluate(() => __speech.finish());
  await page.evaluate(() => __speech.finish());
  assert.equal(await page.locator('.reader-speech-highlight').count(), 0);
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.locator('.reader-slider').evaluate(el => { el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.equal(await page.evaluate(() => __speech.current), null, 'Manual page changes cancel playback');
  await toggle();
  await page.locator('.tl-block').filter({ hasText: 'Translated first bubble.' }).first().waitFor();
  if (await page.locator('.reader-view.controls-hidden').count()) await page.locator('img.reader-page').first().click({ position: { x: 100, y: 400 } });
  await page.getByRole('button', { name: 'Read aloud', exact: true }).click();
  await dialog.getByRole('button', { name: 'Prepare page', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.speech-line')?.textContent === 'Translated first bubble.');
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  assert.equal(await page.evaluate(() => __speech.current.text), 'Translated first bubble.');
  await page.screenshot({ path: `test-results/reader-speech/${engine}-panel.png` });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const header = await page.locator('.reader-bar.top').boundingBox();
  const actions = await page.locator('.reader-actions').boundingBox();
  assert(actions.x >= 0 && actions.x + actions.width <= 390, 'Speech toolbar fits a phone');
  assert(header.height < 150, 'Header remains compact');
  if (await page.locator('.reader-view.controls-hidden').count()) await page.locator('img.reader-page').first().click({ position: { x: 100, y: 400 } });
  await page.screenshot({ path: `test-results/reader-speech/${engine}-highlight.png` });
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.waitForFunction(() => !document.body.classList.contains('reader-active'));
  assert.equal(await page.evaluate(() => __speech.current), null, 'Leaving reader cancels playback');
  await page.evaluate(() => { window.__holdOcr = true; });
  await page.goto(base + '/#/reader?sid=data%3Afixture&url=' + encodeURIComponent(manga.url) + '&chapterUrl=' + encodeURIComponent(chapters[0].url));
  // Turn translation off before making an original-text preparation request.
  await page.waitForFunction(() => document.querySelector('img.reader-page')?.naturalHeight === 1100);
  await toggle();
  await page.evaluate(() => { window.__heldOcr = null; });
  if (await page.locator('.reader-view.controls-hidden').count()) await page.locator('img.reader-page').first().click({ position: { x: 100, y: 400 } });
  await page.getByRole('button', { name: 'Read aloud', exact: true }).click();
  await dialog.getByRole('button', { name: 'Prepare page', exact: true }).click();
  await page.waitForFunction(() => !!window.__heldOcr);
  await dialog.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.evaluate(() => { window.__holdOcr = false; window.__heldOcr(); });
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.speech-line').count(), 0, 'Late OCR cannot revive cancelled playback');
  assert.equal(await page.evaluate(() => __speech.current), null);
  await dialog.getByRole('button', { name: 'Prepare page', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.speech-line').length === 2);
  await dialog.getByRole('button', { name: 'Play', exact: true }).click();
  assert.equal(await page.evaluate(() => __speech.current.text), 'Original first bubble.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.waitForFunction(() => !document.body.classList.contains('reader-active'));
  assert.equal(await page.evaluate(() => __speech.current), null);
  assert.deepEqual(errors, []);
  console.log(`PASS (${engine}): original/translated speech, voice/rate, pause/resume, skip, chapter continuation, highlighting, manual navigation and teardown.`);
} finally { await browser.close(); }
