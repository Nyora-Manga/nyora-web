import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { platform } from '../web/core/platform.js';
import { addBubbleLayouts } from '../web/core/translate/bubble-layout.js';

const read = (path) => readFile(new URL(`../web/${path}`, import.meta.url), 'utf8');

test('the browser keeps its title, start screen, Discord entry and wording', async () => {
  assert.equal(platform.appTitle, 'Nyora — Free Online Manga Reader in Your Browser');
  assert.equal(platform.startRoute, null);
  assert.equal(platform.discordNav, true);
  assert.deepEqual(platform.copy, {});
  const app = await read('app.js');
  assert.match(app, /const BASE_TITLE = platform\.appTitle;/);
  assert.equal(app.match(/router\.start\(routes, startRoute\(\)\)/g).length, 2);
  assert.match(app, /const startRoute = \(\) => platform\.startRoute \|\| \(matchMedia\('\(min-width:761px\)'\)\.matches \? 'library' : 'discover'\);/);
  assert.doesNotMatch(app, /router\.start\(routes, '/);
  assert.match(app, /\.\.\.\(platform\.discordNav \? \[\{ key: 'discord'/);
  assert.match(await read('screens/preferences.js'), /platform\.copy\.preferencesSyncTip \|\| 'Sign in on any device to pick up where you left off'/);
});

test('the PWA, first-run welcome and host-supplied settings sections live in their own modules', async () => {
  const app = await read('app.js');
  assert.match(app, /import \{ setupInstallPrompt, registerServiceWorker, scheduleStoragePersistence \} from '\.\/core\/pwa\.js';/);
  assert.match(app, /import \{ shouldShowWelcome, showWelcome \} from '\.\/screens\/welcome\.js';/);
  assert.doesNotMatch(app, /serviceWorker|beforeinstallprompt/);
  const pwa = await read('core/pwa.js');
  assert.match(pwa, /export function registerServiceWorker\(\)/);
  assert.match(pwa, /export function setupInstallPrompt\(\)/);
  assert.doesNotMatch(await read('screens/welcome.js'), /function populatePreferencesCard|export function showPreferences/);
  const settings = await read('screens/settings.js');
  assert.match(settings, /import \{ showPreferences \} from '\.\/preferences\.js';/);
  for (const id of ['downloads', 'sync', 'tracking', 'backup', 'advanced', 'about']) {
    assert.match(settings, new RegExp(`\\{ id: '${id}', name: '[^']+', icon: '[\\w-]+', \\.\\.\\.sections\\.${id} \\},`), id);
  }
  const sections = await read('screens/settings-sections.js');
  for (const id of ['downloads', 'sync', 'tracking', 'backup', 'advanced', 'about']) assert.match(sections, new RegExp(`^  ${id}: \\{ sub: (platform\\.copy\\.\\w+ \\|\\| )?'[^']+', build: build\\w+ \\},$`, 'm'), id);
  assert.match(sections, /sync: \{ sub: platform\.copy\.syncSub \|\| 'Account, sync and restore'/);
  assert.match(sections, /backup: \{ sub: platform\.copy\.backupSub \|\| 'Export, import and clear data'/);
});

test('Settings AI refinement wording falls back to the browser text', async () => {
  const settings = await read('screens/settings.js');
  assert.match(settings, /\{ info: platform\.copy\.aiRefineInfo \|\| 'Refine each translated page with a language model/);
  assert.match(settings, /\{ info: \(key === 'aiEndpoint' && platform\.copy\.aiEndpointInfo\) \|\| 'Leave empty to use the provider default\.' \}/);
});

test('focus outlines keep the control shape', async () => {
  const css = await read('styles.css');
  assert.match(css, /^:focus-visible \{ outline: 1px solid var\(--accent\); outline-offset: 2px; \}$/m);
});

test('translation pages ask for bubble layout only when the host letters it', async () => {
  assert.equal(platform.translationBubbleLayout, false);
  assert.match(await read('core/translate/engine.js'), /worker\.postMessage\(\{ type: 'page', id, bitmap, lang, bubbleLayout: platform\.translationBubbleLayout \}, \[bitmap\]\);/);
  const worker = await read('core/translate/tl-worker.js');
  assert.match(worker, /handlePage\(m\.id, m\.bitmap, m\.lang \|\| 'ja', m\.bubbleLayout === true\)/);
  assert.match(worker, /blocks: bubbleLayout \? addBubbleLayouts\(sctx, blocks, W, H, rects\) : blocks/);
});

test('bubble layout leaves a block unchanged when it cannot read the page', () => {
  const block = { x: 10, y: 10, w: 20, h: 10, text: 'hi' };
  const failing = { getImageData() { throw new Error('tainted'); } };
  assert.deepEqual(addBubbleLayouts(failing, [block], 200, 200), [block]);
  assert.deepEqual(addBubbleLayouts(failing, [{ ...block, w: 0 }], 200, 200), [{ ...block, w: 0 }]);
});
