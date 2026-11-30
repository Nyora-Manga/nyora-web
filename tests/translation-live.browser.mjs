import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { markChangelogSeen } from './app-version.mjs';

const base = process.env.NYORA_TEST_URL || 'http://127.0.0.1:3000';
const source = process.env.NYORA_TRANSLATION_SOURCE || 'ja';
assert(['ja', 'en'].includes(source));
const engine = process.env.IOS_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const browser = await (engine === 'webkit' ? webkit : chromium).launch({ ...(engine === 'chromium' ? { channel: 'chrome' } : {}) });
await mkdir('test-results/translation-lettering', { recursive: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(source => {
    localStorage.setItem('nyora.web.onboarded.v1', '1');
    localStorage.setItem('nyora.prefs', JSON.stringify({ interfaceLayout: 'IOS_GLASS', experimental: true, reduceMotion: true,
      reader: { mode: 'WEBTOON', translate: false, translateFrom: source, translateTo: source === 'en' ? 'fr' : 'en' } }));
    const NativeWorker = window.Worker;
    window.__tlWorkers = [];
    window.Worker = class extends NativeWorker {
      constructor(...args) { super(...args); if (String(args[0]).includes('tl-worker')) window.__tlWorkers.push(this); }
    };
  }, source);
  await markChangelogSeen(context);
  const page = await context.newPage();
  await page.exposeFunction('reportTranslation', message => {
    if (message.type !== 'progress') console.log('WORKER', JSON.stringify(message));
  });
  page.setDefaultTimeout(12000);
  const pageBytes = Buffer.from(await page.evaluate(source => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 1100;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0, 0, 400, 1100);
    ctx.fillStyle = 'white'; ctx.fillRect(20, 140, 360, 420); ctx.strokeStyle = '#222'; ctx.lineWidth = 3; ctx.strokeRect(20, 140, 360, 420);
    ctx.fillStyle = '#111'; ctx.textAlign='center';
    if(source === 'en') {
      ctx.fillStyle='white'; ctx.beginPath(); ctx.ellipse(200,310,165,120,0,0,Math.PI*2); ctx.fill(); ctx.stroke();
      ctx.fillStyle='#111'; ctx.translate(200,300); ctx.rotate(-12*Math.PI/180); ctx.font='italic 700 30px Arial';
      ctx.fillText('HELLO WORLD',0,0); ctx.fillText('THANK YOU',0,40);
    } else {
      ctx.font='32px Hiragino Sans'; ctx.fillText('こんにちは',200,300); ctx.fillText('ありがとう',200,350);
    }
    return new Promise(resolve => canvas.toBlob(async blob => resolve([...new Uint8Array(await blob.arrayBuffer())])));
  }, source));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const manga = { id: 'progress-fixture', title: 'Translation preview', url: 'https://fixture.test/manga', source: { name: 'data:fixture' } };
  const chapters = [{ id: 'one', url: 'https://fixture.test/chapter/1', title: 'Chapter 1', number: 1 }];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/app/session')) return route.fulfill({ json: { token: 'fixture', expiresIn: 300 } });
    if (path.endsWith('/sources/catalog')) return route.fulfill({ json: { entries: [{ id: 'data:fixture', name: 'Fixture', lang: source }] } });
    if (path.endsWith('/manga/details')) return route.fulfill({ json: { manga, chapters } });
    if (path.endsWith('/manga/pages')) return route.fulfill({ json: { pages: [{ url: base + '/test-page.png' }] } });
    if (path.endsWith('/image')) return route.fulfill({ contentType: 'image/png', body: pageBytes });
    return route.abort();
  });
  await page.route('**/test-page.png', route => route.fulfill({ contentType: 'image/png', body: pageBytes }));

  page.on('console', msg => { if(msg.type()==='error')console.log('CONSOLE',msg.text()); });
  await page.goto(base + '/#/reader?sid=data%3Afixture&url=' + encodeURIComponent(manga.url) + '&chapterUrl=' + encodeURIComponent(chapters[0].url));
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('img.reader-page')?.naturalHeight === 1100);
  await page.locator('.reader-bar.top').getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByText('Translate pages (beta)', { exact: true }).locator('..').locator('.switch').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => {
    window.__translationMessages=[];
    for(const worker of window.__tlWorkers)worker.addEventListener('message', ({data})=>{window.__translationMessages.push(data);window.reportTranslation(data);});
  });
  let last='';
  for(let i=0;i<180;i++) {
    await page.waitForTimeout(2000);
    const status = await page.evaluate(()=>({progress:document.querySelector('.tl-progress')?.textContent, texts:[...document.querySelectorAll('.tl-block')].map(el=>el.textContent), message:window.__translationMessages?.at(-1), toasts:[...document.querySelectorAll('.toast')].map(el=>el.textContent)}));
    const current=JSON.stringify(status);
    if(current!==last){console.log(current);last=current;}
    if(status.toasts.some(t=>t.includes('Translation paused')))throw Error(current);
    if(status.message?.type==='page-result' && !status.message.blocks.length)throw Error('No text recognised in the real OCR fixture');
    if(!status.progress && status.texts.length){assert(status.texts.some(t=>(source==='en'?/bonjour/i:/hello/i).test(t)), 'Translated greeting must be visible'); const appearance=status.message?.blocks?.[0]?.appearance; assert(appearance, 'Real worker must attach lettering metadata');
      if(source==='en'){assert(appearance.quad, 'Tilted OCR text retains its plane'); assert.equal(appearance.fontWeight,700); assert.equal(appearance.fontStyle,'italic');}
      console.log('PASS: Real '+source+' OCR, lettering and translation rendered in the reader'); break;}
    if(i===179)throw Error('No translated text after six minutes: '+current);
  }
  await page.screenshot({path:`test-results/translation-lettering/live-${source}-${engine}.png`});
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
