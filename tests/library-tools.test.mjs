import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as tools from '../web/core/library-tools.js';
import { platform } from '../web/core/platform.js';

const entries = [
  { id: 'one', title: 'Blue Garden', url: '/blue', source: { name: 'data:alpha' }, altTitles: ['Azure Garden'] },
  { id: 'two', title: 'Blue Garden', url: '/blue', source: { name: 'data:beta' } },
  { id: 'three', title: 'Amber Road', url: '/amber', source: { name: 'data:alpha' } },
];
const history = [
  { sourceId: 'data:alpha', mangaUrl: '/blue', updatedAt: 10 },
  { sourceId: 'data:alpha', mangaUrl: '/amber', updatedAt: 50 },
];
const ids = (rows) => rows.map((row) => row.id);

test('library search, source and history filters combine on exact source identities', () => {
  assert.deepEqual(ids(tools.selectLibraryEntries(entries, { query: 'azure' })), ['one']);
  assert.deepEqual(ids(tools.selectLibraryEntries(entries, { query: 'blue', source: 'data:beta' })), ['two']);
  assert.deepEqual(ids(tools.selectLibraryEntries(entries, { reading: 'with-history' }, history)), ['one', 'three']);
  assert.deepEqual(ids(tools.selectLibraryEntries(entries, { reading: 'no-history' }, history)), ['two']);
});

test('library sorts by title and by most recent read', () => {
  assert.deepEqual(ids(tools.selectLibraryEntries(entries, { sort: 'title' })), ['three', 'one', 'two']);
  assert.deepEqual(ids(tools.selectLibraryEntries(entries, { sort: 'read' }, history)), ['three', 'one', 'two']);
  assert.ok(tools.LIBRARY_SORTS.some((sort) => sort.value === 'new-chapters'));
});

test('filter state helpers report and reset only presentation filters', () => {
  assert.equal(tools.hasLibraryFilters({ query: ' ', reading: 'all' }), false);
  assert.equal(tools.hasLibraryFilters({ downloaded: true }), true);
  assert.deepEqual(tools.resetLibraryFilters({ query: 'x', source: 'data:alpha', reading: 'with-history', keep: 1, completed: true }),
    { query: '', source: '', reading: 'all', keep: 1, downloaded: false, completed: false, newChapters: false });
  assert.deepEqual(tools.librarySourceOptions(entries, [{ id: 'data:beta', name: 'Beta' }]), [{ value: 'data:alpha', label: 'alpha' }, { value: 'data:beta', label: 'Beta' }]);
});

test('the browser library and cards keep their own presentation', async () => {
  assert.equal(platform.libraryTools, null);
  const library = await readFile(new URL('../web/screens/library.js', import.meta.url), 'utf8');
  const ui = await readFile(new URL('../web/core/ui.js', import.meta.url), 'utf8');
  assert.match(library, /const SORTS = platform\.libraryTools \? LIBRARY_SORTS : \[/);
  assert.match(library, /: segmented\(SORTS, state\.sort,/);
  assert.match(library, /favSection = el\('div', \{ class: 'library-favourites' \}, sortRow, chipsEl, gridHost\);/);
  assert.match(ui, /roomCard \? \{ class: 'card reading-room-card' \} : \{ class: 'card', role: 'button', tabindex: '0' \}/);
  assert.match(ui, /attachContextMenu\(node, getCardActions\);/);
});
