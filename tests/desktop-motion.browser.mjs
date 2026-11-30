// Desktop download feedback and Glass chrome in a real browser, measured through the live
// animation list and computed geometry rather than by matching CSS declarations.
// Run with: node --test tests/desktop-motion.browser.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const pages = {
  '/downloads.html': `<!doctype html><html data-nyora-platform="desktop"><head><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/desktop.css"></head><body>
    <main id="view"><ul class="d2-chapter-list">
      <li class="d2-ch"><span class="d2-ch-rail"></span><div class="d2-ch-main"><div class="d2-ch-name">Chapter 1</div></div>
        <button id="queued" class="btn btn-ghost icon-btn d2-dl dl-queued" aria-label="Download"></button>
        <button id="plain" class="btn btn-ghost icon-btn d2-dl" aria-label="Download"></button></li>
    </ul>
    <section class="library-resume" id="resume"><div class="library-resume-art"></div><div class="library-resume-copy">Continue reading</div></section></main>
    <div class="toast hidden" id="toast"></div></body></html>`,
  '/glass.html': `<!doctype html><html data-nyora-platform="desktop" data-ui-layout="IOS_GLASS"><head><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/desktop.css"><link rel="stylesheet" href="/ios.css"></head><body data-route="library">
    <aside class="sidebar" id="sidebar"></aside>
    <div class="main"><header class="topbar" id="topbar"><span>Library</span></header>
      <section id="desktop-source-status" hidden><p>Fixture source needs a check.</p></section>
      <main class="view" id="view"><h1 class="page-title">Library</h1></main></div></body></html>`,
};

async function browserFixture() {
  const server = createServer(async (request, response) => {
    try {
      if (request.url.endsWith('.css')) { response.setHeader('Content-Type', 'text/css'); response.end(await readFile(new URL('../web' + request.url, import.meta.url))); }
      else if (pages[request.url]) { response.setHeader('Content-Type', 'text/html'); response.end(pages[request.url]); }
      else { response.writeHead(404); response.end(); }
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: process.env.CHROMIUM_CHANNEL || 'chrome' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    return { page, base, close: async () => { await browser.close(); await new Promise(resolve => server.close(resolve)); } };
  } catch (error) { await browser?.close(); await new Promise(resolve => server.close(resolve)); throw error; }
}

const running = (selector, subtree = false) => `document.querySelector(${JSON.stringify(selector)}).getAnimations({ subtree: ${subtree} }).filter(a => a.playState === 'running').length`;
const showToast = `(() => { const t = document.getElementById('toast'); t.classList.add('hidden'); void t.offsetWidth; t.textContent = 'Queued Chapter 1'; t.classList.remove('hidden'); return true; })()`;

test('desktop toast entrance and queued-download ring animate, stay centred, and never run under reduced motion', { timeout: 30000 }, async () => {
  const fixture = await browserFixture(); const { page } = fixture;
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(fixture.base + '/downloads.html');
    await page.evaluate(showToast);
    assert.equal(await page.evaluate(running('#toast')), 1, 'a shown toast runs exactly one entrance animation');
    const centred = await page.evaluate(() => { const r = document.getElementById('toast').getBoundingClientRect(); return Math.abs(r.left + r.width / 2 - innerWidth / 2) < 2; });
    assert.equal(centred, true, 'the toast stays horizontally centred while it enters');
    assert.ok(await page.evaluate(running('#queued', true)) >= 1, 'a queued chapter download pulses while it waits');
    assert.equal(await page.evaluate(running('#plain', true)), 0, 'an idle download button is still');

    await page.evaluate(() => document.body.classList.add('reduce-motion'));
    await page.evaluate(showToast);
    assert.equal(await page.evaluate(running('#toast')), 0, 'the in-app reduced motion setting stops the toast entrance');
    assert.equal(await page.evaluate(running('#queued', true)), 0, 'the in-app reduced motion setting stops the queued ring');
    await page.evaluate(() => document.body.classList.remove('reduce-motion'));

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(showToast);
    assert.equal(await page.evaluate(running('#toast')), 0, 'reduced motion shows the toast without animation');
    assert.equal(await page.evaluate(running('#queued', true)), 0, 'reduced motion stops the queued ring');
    const readable = await page.evaluate(() => ({
      toast: getComputedStyle(document.getElementById('toast')).display !== 'none' && getComputedStyle(document.getElementById('toast')).opacity === '1',
      queuedDiffers: getComputedStyle(document.getElementById('queued')).color !== getComputedStyle(document.getElementById('plain')).color,
    }));
    assert.deepEqual(readable, { toast: true, queuedDiffers: true }, 'every state stays visible without motion');
  } finally { await fixture.close(); }
});

test('the continue-reading accent bar sits on the straight edge, clear of the rounded corners', { timeout: 30000 }, async () => {
  const fixture = await browserFixture(); const { page } = fixture;
  try {
    await page.goto(fixture.base + '/downloads.html');
    const bar = await page.evaluate(() => {
      const card = document.getElementById('resume'), style = getComputedStyle(card, '::before');
      const radius = parseFloat(getComputedStyle(card).borderTopLeftRadius);
      return { radius, top: parseFloat(style.top), bottom: parseFloat(style.bottom), height: parseFloat(style.height), cardHeight: card.clientHeight };
    });
    assert.ok(bar.top >= bar.radius && bar.bottom >= bar.radius, `the bar starts and ends past the ${bar.radius}px corners`);
    assert.ok(Math.abs(bar.top + bar.height + bar.bottom - bar.cardHeight) < 2, 'the bar spans the card between its insets');
  } finally { await fixture.close(); }
});

test('a desktop source notice under the floating Glass header clears the header and keeps the view close', { timeout: 30000 }, async () => {
  const fixture = await browserFixture(); const { page } = fixture;
  try {
    for (const viewport of [{ width: 1280, height: 860 }, { width: 1280, height: 680 }, { width: 700, height: 860 }]) {
      await page.setViewportSize(viewport);
      await page.goto(fixture.base + '/glass.html');
      const hiddenPadding = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById('view')).paddingTop));
      await page.evaluate(() => { document.getElementById('desktop-source-status').hidden = false; });
      const shown = await page.evaluate(() => {
        const header = document.getElementById('topbar').getBoundingClientRect(), notice = document.getElementById('desktop-source-status').getBoundingClientRect();
        const view = document.getElementById('view'), title = view.querySelector('.page-title').getBoundingClientRect();
        return { headerBottom: header.bottom, noticeTop: notice.top, noticeBottom: notice.bottom, titleTop: title.top, padding: parseFloat(getComputedStyle(view).paddingTop) };
      });
      const at = `${viewport.width}x${viewport.height}`;
      assert.ok(shown.noticeTop >= shown.headerBottom, `${at}: the notice starts below the floating header`);
      assert.ok(shown.noticeTop - shown.headerBottom <= 16, `${at}: the notice sits close under the header`);
      assert.ok(shown.padding < hiddenPadding, `${at}: the view drops the header clearance the notice now provides`);
      assert.ok(shown.titleTop >= shown.noticeBottom, `${at}: the page title stays below the notice`);
    }
  } finally { await fixture.close(); }
});
