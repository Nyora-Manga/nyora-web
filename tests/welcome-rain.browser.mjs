// The welcome's flat rain: present and decorative, lighter on phones, and off under reduced
// motion (the OS setting and the app's own). Run after npm run build.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const project = resolve(import.meta.dirname, '..');
const root = resolve(project, 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const name = new URL(req.url, 'http://localhost').pathname;
    const path = resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!path.startsWith(root + '/')) throw Error('Path');
    res.setHeader('content-type', types[extname(path)] || 'application/octet-stream');
    res.end(await readFile(path));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch({ headless: true, channel: process.env.CHROMIUM_CHANNEL || 'chrome' });

async function open({ viewport = { width: 1280, height: 800 }, reducedMotion = 'no-preference', prefs = {} } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion, serviceWorkers: 'block' });
  await context.addInitScript((prefs) => localStorage.setItem('nyora.prefs', JSON.stringify(prefs)), prefs);
  await context.route('https://**/*', (route) => route.abort());
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector('.wlc .wlc-rain', { state: 'attached' });
  const rain = await page.evaluate(() => {
    const layer = document.querySelector('.wlc-rain');
    const drop = layer.querySelector('.wlc-drop');
    const s = getComputedStyle(drop);
    return {
      hidden: layer.getAttribute('aria-hidden'), position: getComputedStyle(layer).position,
      display: getComputedStyle(layer).display, layers: layer.children.length,
      drops: layer.querySelectorAll('.wlc-drop').length, animation: s.animationName, width: s.width,
      pointer: getComputedStyle(layer).pointerEvents,
    };
  });
  return { context, page, rain };
}

try {
  const desktop = await open();
  assert.equal(desktop.rain.hidden, 'true', 'rain is aria-hidden');
  assert.equal(desktop.rain.position, 'fixed', 'rain takes no layout space');
  assert.equal(desktop.rain.pointer, 'none', 'rain never takes a click');
  assert.ok(desktop.rain.layers <= 2, 'two depths at most');
  assert.equal(desktop.rain.animation, 'wlc-fall');
  assert.equal(desktop.rain.width, '1px', 'thin streaks');
  assert.notEqual(desktop.rain.display, 'none', 'rain shows with motion allowed');
  // It falls: the transform moves between two frames.
  const at = () => desktop.page.evaluate(() => getComputedStyle(document.querySelector('.wlc-drop')).transform);
  const first = await at(); await desktop.page.waitForTimeout(150);
  assert.notEqual(await at(), first, 'drops move');
  // Closing the welcome stops it.
  await desktop.page.getByRole('button', { name: /continue as guest/i }).click();
  await desktop.page.getByRole('button', { name: /start reading/i }).click();
  await desktop.page.waitForFunction(() => !document.querySelector('.wlc-drop') || getComputedStyle(document.querySelector('.wlc-drop')).animationPlayState === 'paused');
  await desktop.context.close();

  const phone = await open({ viewport: { width: 390, height: 844 } });
  assert.ok(phone.rain.drops * 3 <= desktop.rain.drops, `phones get far fewer drops (${phone.rain.drops} vs ${desktop.rain.drops})`);
  await phone.context.close();

  const os = await open({ reducedMotion: 'reduce' });
  assert.equal(os.rain.display, 'none', 'off under prefers-reduced-motion');
  await os.context.close();

  const app = await open({ prefs: { reduceMotion: true } });
  assert.equal(app.rain.display, 'none', "off under the app's reduce-motion setting");
  await app.context.close();
  console.log('welcome rain: ok');
} finally {
  await browser.close(); server.close();
}
