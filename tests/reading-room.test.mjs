import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { platform } from '../web/core/platform.js';

const read = (path) => readFile(new URL(`../web/${path}`, import.meta.url), 'utf8');
const [explore, discover, settings, details, downloads] = await Promise.all(
  ['screens/explore.js', 'screens/discover.js', 'screens/settings.js', 'screens/details.js', 'screens/downloads.js'].map(read));
const inner = (source, name) => {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf('\n  }\n', start) + 4);
};
const node = (tag, props, ...children) => ({ tag, props: props || {}, children, classList: { add() {}, toggle() {} } });

test('the Reading Room presentation is shared; only Settings width and the catalogue link vary by host', () => {
  assert.equal(platform.readingRoom, false);
  assert.equal(platform.mangaCatalogue, true);
  assert.match(explore, /title: 'Sources'/);
  assert.match(explore, /class: 'explore-sources reading-room-sources'/);
  assert.match(settings, /const wideLayout = \(\) => platform\.readingRoom \|\| matchMedia\('\(min-width:761px\)'\)\.matches;/);
  assert.match(settings, /if \(wideLayout\(\)\) \{ renderReadingRoom\(view, params\); return; \}/);
  assert.match(details, /el\('div', \{ class: 'reading-chapter-searchbar' \}, chapterSearch\)/);
  assert.match(downloads, /el\('details', \{ class: 'dl-storage-actions reading-download-actions' \}/);
  assert.match(discover, /sectionHeader\('Discover', \.\.\.\(platform\.mangaCatalogue \? \[el\('a', \{ class: 'btn btn-ghost', href: '\/manga\/' \}, 'Browse manga catalogue'\)\] : \[\]\)\)/);
  assert.match(explore, /'aria-label': 'Search the source catalogue'/);
});

test('keyboard activation on a source tile pin pins without also opening the source', () => {
  const calls = [];
  const sourceTile = Function('deps', `const { el, iconBtn, togglePin, selectSource, medallion, langLabel } = deps;\n${inner(explore, 'sourceTile')}\nreturn sourceTile;`)({
    el: node, iconBtn: (icon, onClick, title) => node('button', { onClick, title }),
    togglePin: () => calls.push('pin'), selectSource: () => calls.push('open'), medallion: () => node('i'), langLabel: () => 'English',
  });
  const tile = sourceTile({ id: 'source', name: 'Source', lang: 'en' });
  const pin = tile.children[0];
  tile.props.onKeydown({ target: pin, currentTarget: tile, key: 'Enter', preventDefault() {} });
  assert.deepEqual(calls, []);
  pin.props.onClick({ stopPropagation() {} });
  tile.props.onKeydown({ target: tile, currentTarget: tile, key: ' ', preventDefault() {} });
  assert.deepEqual(calls, ['pin', 'open']);
});

test('discovery reports a failure, not an empty feed, when every provider fails', async () => {
  const start = discover.indexOf('async function fetchAnilistFeed() {');
  const body = discover.slice(start, discover.indexOf('\n}\n', start) + 2);
  const fails = async () => { throw new Error('offline'); };
  const make = (deps) => Function('deps', `const { readFeedCache, fetchSnapshot, fetchFromAniList, fetchFromMangaBaka, feedNonEmpty, writeFeedCache, FEED_TTL } = deps;\n${body}\nreturn fetchAnilistFeed;`)(deps);
  const base = { readFeedCache: () => null, fetchSnapshot: async () => null, fetchFromAniList: fails, fetchFromMangaBaka: fails, feedNonEmpty: () => false, writeFeedCache() {}, FEED_TTL: 1 };
  await assert.rejects(make(base)(), /could not be loaded/);
  const feed = { trending: [] };
  assert.equal(await make({ ...base, fetchFromMangaBaka: async () => feed })(), feed);
});
