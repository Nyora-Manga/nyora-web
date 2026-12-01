import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { platform } from '../web/core/platform.js';

const read = (path) => readFile(new URL(`../web/${path}`, import.meta.url), 'utf8');
// A top-level or nested function, sliced out of a module's source.
function slice(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, `${start} … ${end}`);
  return source.slice(a, b);
}

test('the browser keeps its image loader, bookmarks, cover backfill and search width', () => {
  assert.equal(platform.applyImage, null);
  assert.equal(platform.sourceAccess, null);
  assert.equal(platform.publicImageCors, false);
  assert.equal(platform.exactBookmarks, false);
  assert.equal(platform.favouriteCoverBackfill, true);
  assert.equal(platform.searchConcurrency, 6);
});

test('device storage reads and writes localStorage and tolerates a blocked store', async () => {
  const values = new Map();
  globalThis.localStorage = { getItem: (k) => (values.has(k) ? values.get(k) : null), setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) };
  const storage = await import('../web/core/device-storage.js');
  assert.equal(storage.readLocal('k'), null);
  storage.writeLocal('k', 'v'); assert.equal(storage.readLocal('k'), 'v');
  storage.removeLocal('k'); assert.equal(storage.readLocal('k'), null);
  globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(storage.readLocal('k'), null);
  assert.doesNotThrow(() => { storage.writeLocal('k', 'v'); storage.removeLocal('k'); });
  delete globalThis.localStorage;
});

test('preferences keep their localStorage key and merge before saving in the browser', async () => {
  const prefs = await read('core/prefs-storage.js');
  assert.match(prefs, /const STORAGE_KEY = 'nyora\.prefs';/);
  assert.match(prefs, /const MANGA_CACHE_KEY = 'nyora\.mangacache\.v1';/);
  assert.match(prefs, /^export const commitPrefs = null;$/m);
  assert.match(prefs, /^export const prefDefaults = \{\};$/m);
  const store = await read('core/store.js');
  assert.match(store, /deepMerge\(prefs, patch\);\n {6}writePrefs\(prefs\);/);
  assert.doesNotMatch(store, /localStorage\./);
});

test('incognito and oversized searches stay out of the recent list', async () => {
  const search = await read('screens/search.js');
  const code = slice(search, 'function getRecent() {', '// ---- relevance');
  const writes = [];
  let incognito = false;
  let saved = JSON.stringify(['old query']);
  const make = Function('readLocal', 'writeLocal', 'removeLocal', 'store', 'RECENT_KEY', 'RECENT_MAX', `${code}\nreturn { pushRecent, clearRecent, getRecent };`);
  const api = make(() => saved, (k, v) => { writes.push([k, v]); saved = v; }, (k) => writes.push([k, null]), { get: () => ({ incognito }) }, 'nyora.search.recent', 10);
  incognito = true; api.pushRecent('private'); assert.deepEqual(writes, []);
  incognito = false; api.pushRecent('x'.repeat(201)); assert.deepEqual(writes, []);
  api.pushRecent(' Old Query '); assert.deepEqual(JSON.parse(writes.at(-1)[1]), ['Old Query']);
  api.pushRecent('new'); assert.deepEqual(api.getRecent(), ['new', 'Old Query']);
  api.clearRecent(); assert.deepEqual(writes.at(-1), ['nyora.search.recent', null]);
  assert.match(search, /const BATCH_SIZE = platform\.searchConcurrency;/);
});

test('a search left mid-way stops its workers and restores as stopped', async () => {
  const search = await read('screens/search.js');
  assert.doesNotMatch(search, /token [!=]== runState\.token\)/);
  assert.match(search, /while \(token === runState\.token && results\.isConnected\) \{/);
  assert.match(search, /runState\.stopped = runState\.done < runState\.total;/);
});

test('read marks live in the library and Mark all saves them once', async () => {
  const library = await read('core/library.js');
  assert.match(library, /const READ_KEY = 'nyora\.read\.marks\.v1';/);
  const marks = slice(library, '  readMarks(mangaId) {', '  // ====');
  const values = { m: { read: ['a'], unread: ['b'] } };
  const lib = Function('loadReadMarks', 'saveReadMarks', `return {${marks}};`)(() => structuredClone(values), (all) => Object.assign(values, all));
  assert.deepEqual(lib.readMarks('m'), { read: ['a'], unread: ['b'] });
  assert.deepEqual(lib.readMarks('none'), { read: [], unread: [] });
  lib.saveReadMarks({ mangaId: 'n', read: new Set(['c']), unread: [] });
  assert.deepEqual(values.n, { read: ['c'], unread: [] });
  const details = await read('screens/details.js');
  assert.doesNotMatch(details, /localStorage/);
  assert.equal(details.match(/saveOverrides\(mangaId, overrides\); renderRows\(\); toast\('Marked all (un)?read'\);/g).length, 2);
  assert.match(details, /platform\.copy\.noTrackersHint \|\| 'No trackers connected/);
});

test('a reader retry replaces its _r parameter instead of stacking another', async () => {
  const reader = await read('screens/reader.js');
  let now = 1000;
  const bustPage = Function('location', 'Date', `${slice(reader, '  function bustPage(p) {', '  function brokenPage(p, i) {')}\nreturn bustPage;`)({ origin: 'https://web.nyora.xyz' }, { now: () => now++ });
  const first = bustPage({ url: '/image?u=x&_r=1', index: 2 }), second = bustPage(first);
  const url = new URL(second.url);
  assert.equal(url.searchParams.getAll('_r').length, 1);
  assert.equal(url.searchParams.get('u'), 'x');
  assert.equal(second.index, 2);
  assert.equal(bustPage(null), null);
});

test('reader preferences report a failed save; durable offline books save their own', async () => {
  const reader = await read('screens/reader.js');
  const savePrefs = slice(reader, '  async function savePrefs() {', '  // Page lists this visit');
  const run = (local, library) => Function('st', 'local', 'library', 'platform', `const mode='PAGED',fit='WIDTH',preloadChapters=1,webtoonWidth=70,autoLevel=2,translateTo='en',translateFrom='ja';${savePrefs}\nreturn savePrefs();`)(
    { manga: { id: 'm' }, grade: { brightness: 0, contrast: 1, saturation: 1, invert: 0, palette: '' } }, local, library, { mutate: (op) => op() });
  await assert.rejects(run(null, { saveMangaPrefs() { throw new Error('quota'); } }), /quota/);
  const session = { state: {} };
  await run(session, null); assert.equal(session.state.prefs.readerMode, 'PAGED');
  let saved; const durable = { state: {}, savePreferences: async (prefs) => { saved = prefs; } };
  await run(durable, null); assert.equal(saved.mangaId, 'm'); assert.equal(durable.state.prefs, saved);
  assert.match(reader, /if \(params\?\.local && !local && restoreLocalReader\) \{/);
  assert.match(await read('core/local-reader.js'), /^export const restoreLocalReader = null;$/m);
});

test('explore offers to install a deep-linked source it does not have', async () => {
  const explore = await read('screens/explore.js');
  assert.match(explore, /' is not installed\.'/);
  assert.match(explore, /btn\('Install source', \{ variant: 'accent'/);
  assert.match(explore, /verification\[_ \]required/);
  assert.match(explore, /return platform\.sourceAccess \? sourceVerificationButton\(source\) : null;/);
  assert.doesNotMatch(explore, /localStorage/);
});

test('downloads confirm before deleting offline files and use a host reader when there is one', async () => {
  const downloads = await read('screens/downloads.js');
  assert.match(downloads, /confirmDialog\('Delete finished downloads and their offline files\?'\)/);
  assert.match(downloads, /confirmDialog\('Delete this download and its offline files\?'\)/);
  assert.match(downloads, /if \(typeof downloads\.open === 'function'\) \{/);
  assert.equal(downloads.match(/(res|result)\.status === 'cancelled' \? 'Export cancelled'/g).length, 2);
});

test('a modal action that fails keeps the dialog open and says why', async () => {
  const ui = await read('core/ui.js');
  assert.match(ui, /try \{ keep = a\.onClick && \(await a\.onClick\(\)\) === false; \}\n\s+catch \(error\) \{ toast\(error\.message \|\| 'Could not complete this action'\); return; \}/);
  assert.match(ui, /if \(platform\.applyImage\) return platform\.applyImage\(img, url, headers, onFail\);/);
});

test('MangaBaka searches use its current API host, which the CSP allows', async () => {
  for (const file of ['screens/discover.js', 'screens/suggestions.js']) assert.match(await read(file), /const MB_SEARCH = 'https:\/\/api\.mangabaka\.org\/v1\/series\/search';/);
  assert.match(await read('_headers'), /connect-src [^\n]*https:\/\/api\.mangabaka\.org/);
});

test('browser-only startup work runs only with its platform capability', async () => {
  const app = await read('app.js');
  for (const [capability, call] of [['pwa', 'setupInstallPrompt()'], ['pwa', 'registerServiceWorker()'], ['pwa', 'scheduleStoragePersistence()'],
    ['migrations', 'scheduleMigrations()'], ['autoSync', 'initAutoSync()']]) {
    assert.match(app, new RegExp(`^if \\(capabilities\\.${capability}\\) ${call.replace(/[()]/g, '\\$&')};$`, 'm'), call);
  }
  assert.match(app, /^if \(capabilities\.welcome && shouldShowWelcome\(\)\) \{$/m);
  assert.match(app, /if \(capabilities\.changelog && shouldShowChangelog\(\)\) setTimeout/);
  for (const [name, on] of Object.entries(platform.capabilities)) assert.equal(on, true, name);
  assert.doesNotMatch(app, /localStorage\.|requestStoragePersistence|startMigrations/);
  assert.match(await read('core/pwa.js'), /export function scheduleStoragePersistence\(\)/);
  assert.match(await read('core/migrations.js'), /export function scheduleMigrations\(\)/);
});
