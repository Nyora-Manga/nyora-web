// Deletions made on web reach the cloud as tombstones, and pulls apply rows by
// last-write-wins, against a fake sync server with the real server's semantics:
// upsert keeps a row only when its updated_at is strictly greater (ISO strings,
// compared lexicographically); select returns rows with updated_at > since.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { syncTable } from '../web/core/sync-schema.js';

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};
globalThis.window = { location: { origin: 'https://reader.test' }, dispatchEvent() {} };
globalThis.NYORA_HELPER_URL = 'https://helper.test';
const { api } = await import('../web/core/api.js');
const libraryModule = await import('../web/core/library.js');
const library = libraryModule.default;
const { TOMBSTONE_TTL_MS } = libraryModule;
const { syncNow, restoreFromCloud } = await import('../web/core/sync.js');

const SOURCE = 'data:mangadex';
const DAY = 24 * 60 * 60_000;
const manga = (id) => ({ id, title: `Title ${id}`, url: `/title/${id}`, source: { name: SOURCE } });

let server;
let upserts;

function rowKey(table, row) {
  return syncTable(table).key.map((k) => String(row[k])).join('\u0000');
}

// Another device's write: through the same LWW rule as ours.
function serverWrite(table, row) {
  const store = server.tables[table] || (server.tables[table] = new Map());
  const key = rowKey(table, row);
  const stored = store.get(key);
  if (!stored || String(row.updated_at || '') > String(stored.updated_at || '')) store.set(key, { ...row, user_id: 'u' });
}

function serverRow(table, ...key) {
  return (server.tables[table] || new Map()).get(key.map(String).join('\u0000'));
}

beforeEach(async () => {
  storage.clear();
  server = { tables: {}, offsetMs: 0, extraSelect: {}, failUpsert: new Set() };
  upserts = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url, 'https://reader.test');
    const body = init.body ? JSON.parse(init.body) : null;
    const headers = { 'Content-Type': 'application/json', Date: new Date(Date.now() + server.offsetMs).toUTCString() };
    if (u.pathname === '/app/session') return Response.json({ token: 'test-ticket', expiresIn: 300 });
    let data = u.pathname === '/sources/catalog' ? { entries: [{ id: SOURCE, name: 'MangaDex' }] } : { entries: [] };
    if (body?.action === 'upsert') {
      if (server.failUpsert.has(body.table)) return new Response('{"error":"down"}', { status: 500, headers });
      upserts.push(body);
      for (const row of body.rows) serverWrite(body.table, row);
      data = { ok: true };
    }
    if (body?.action === 'select') {
      const rows = [...(server.tables[body.table] || new Map()).values()].filter((r) => String(r.updated_at || '') > body.since);
      data = { data: [...rows, ...(server.extraSelect[body.table] || [])] };
    }
    return new Response(JSON.stringify(data), { status: 200, headers });
  };
  await api.refreshSources();
  library.importData({});
  signIn('u');
});

function signIn(uid) {
  localStorage.setItem('nyora.sync.session.v1', JSON.stringify({ access_token: 'test', user_id: uid }));
}

function signOut() {
  localStorage.removeItem('nyora.sync.session.v1');
}

const tombs = () => library.exportData().tombstones;
const pushedRows = (table) => upserts.filter((u) => u.table === table).flatMap((u) => u.rows);
const pushedDeletes = (table) => pushedRows(table).filter((r) => r.deleted_at);
const allPushedDeletes = () => upserts.flatMap((u) => u.rows).filter((r) => r.deleted_at);

test('deleting a favourite pushes a tombstone stamped on the server clock, once', async () => {
  server.offsetMs = 10 * 60_000; // server clock ten minutes ahead of this device
  library.toggleFavourite(manga('1'));
  await syncNow();
  assert.equal(serverRow('nyora_favourite', '1').deleted_at, null);

  const before = Date.now();
  library.removeFavourite('1');
  const local = tombs().favourites['1'];
  assert.ok(local && !local.pushedAt, 'kept as a pending tombstone');
  assert.ok(local.deletedAt >= before + server.offsetMs - 2000, 'stamped on the server clock');

  upserts = [];
  await syncNow();
  const [row] = pushedDeletes('nyora_favourite');
  assert.equal(row.manga_id, '1');
  assert.equal(row.updated_at, row.deleted_at, 'updated_at is the deletion time');
  assert.equal(Date.parse(row.deleted_at), local.deletedAt);
  assert.ok(serverRow('nyora_favourite', '1').deleted_at, 'the server now holds the deletion');
  assert.ok(tombs().favourites['1'].pushedAt, 'acknowledged after the upsert');

  upserts = [];
  await syncNow();
  assert.deepEqual(allPushedDeletes(), [], 'an acknowledged tombstone is not resent');
});

test('history, bookmark, category-link and category removals push tombstones', async () => {
  const m = manga('2');
  library.toggleFavourite(m);
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 1 });
  library.addBookmark({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 3 });
  const { id: categoryId } = library.createCategory('Later');
  library.addToCategory({ mangaId: '2', categoryId });
  await syncNow();
  assert.equal(serverRow('nyora_bookmark', '2:ch1:3').deleted_at, null);
  assert.equal(serverRow('nyora_manga_category', '2', categoryId).deleted_at, null);

  library.removeHistory({ mangaId: '2' });
  library.removeBookmark({ mangaId: '2', chapterId: 'ch1', page: 3 });
  library.removeFromCategory({ mangaId: '2', categoryId });
  library.deleteCategory(categoryId);
  await syncNow();

  assert.ok(serverRow('nyora_history', '2').deleted_at);
  assert.equal(serverRow('nyora_history', '2').source_id, SOURCE);
  assert.ok(serverRow('nyora_bookmark', '2:ch1:3').deleted_at);
  assert.ok(serverRow('nyora_manga_category', '2', categoryId).deleted_at);
  const category = serverRow('nyora_category', categoryId);
  assert.ok(category.deleted_at);
  assert.equal(category.title, 'Later', 'the tombstone does not blank the row');
  assert.equal(serverRow('nyora_favourite', '2').deleted_at, null, 'the favourite itself was kept');
});

test('removing a favourite also removes its category links on other devices', async () => {
  library.toggleFavourite(manga('3'));
  const { id: categoryId } = library.createCategory('Shelf');
  library.addToCategory({ mangaId: '3', categoryId });
  await syncNow();
  library.toggleFavourite(manga('3'));
  await syncNow();
  assert.ok(serverRow('nyora_favourite', '3').deleted_at);
  assert.ok(serverRow('nyora_manga_category', '3', categoryId).deleted_at);
});

test('re-adding after a delete clears the tombstone and pushes a newer live row', async () => {
  server.offsetMs = 10 * 60_000; // deletions land ahead of this device's clock
  library.toggleFavourite(manga('4'));
  await syncNow();
  library.removeFavourite('4');
  await syncNow();
  const deletedAt = Date.parse(serverRow('nyora_favourite', '4').deleted_at);

  library.toggleFavourite(manga('4'));
  assert.equal(tombs().favourites['4'], undefined, 'tombstone cleared');
  assert.ok(library.exportData().favourites['4'].addedAt > deletedAt, 'the new copy is later than its tombstone');

  await syncNow();
  const row = serverRow('nyora_favourite', '4');
  assert.equal(row.deleted_at, null, 'the live row replaced the tombstone on the server');
  assert.ok(Date.parse(row.updated_at) > deletedAt);
  assert.equal(library.isFavourite('4'), true, 'and the pull did not delete it again');
});

test('re-adding before the delete was pushed sends no tombstone at all', async () => {
  const m = manga('5');
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 0 });
  library.addBookmark({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 2 });
  await syncNow();
  library.removeHistory({ mangaId: '5' });
  library.removeBookmark({ mangaId: '5', chapterId: 'ch1', page: 2 });
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch2', page: 0 });
  library.addBookmark({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 2 });
  upserts = [];
  await syncNow();
  assert.deepEqual(allPushedDeletes(), []);
  assert.equal(serverRow('nyora_history', '5').chapter_id, 'ch2');
  assert.equal(serverRow('nyora_bookmark', '5:ch1:2').deleted_at, null);
});

test('a stale remote delete does not remove a newer local item', async () => {
  const m = manga('6');
  library.toggleFavourite(m);
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 0 });
  await syncNow();
  // A response carrying an older deletion (a lagging node, or another device's
  // delete from before this one re-read and re-added the title).
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  server.extraSelect.nyora_favourite = [{ manga_id: '6', updated_at: old, deleted_at: old }];
  server.extraSelect.nyora_history = [{ manga_id: '6', source_id: SOURCE, updated_at: old, deleted_at: old }];
  await syncNow();
  assert.equal(library.isFavourite('6'), true);
  assert.ok(library.exportData().history['6']);
});

test('a stale remote live row does not resurrect a newer local delete', async () => {
  const m = manga('7');
  library.toggleFavourite(m);
  library.addBookmark({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 1 });
  await syncNow();
  library.removeFavourite('7');
  library.removeBookmark({ mangaId: '7', chapterId: 'ch1', page: 1 });
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  server.extraSelect.nyora_manga = [{ id: '7', title: 'Title 7', url: '/title/7', source_ref: `{"name":"${SOURCE}"}`, updated_at: old }];
  server.extraSelect.nyora_favourite = [{ manga_id: '7', updated_at: old, deleted_at: null }];
  server.extraSelect.nyora_bookmark = [{ id: '7:ch1:1', manga_id: '7', chapter_id: 'ch1', page: 1, updated_at: old, deleted_at: null }];
  await syncNow();
  assert.equal(library.isFavourite('7'), false);
  assert.equal(library.bookmarks().entries.length, 0);
  assert.ok(tombs().favourites['7'], 'the tombstone still guards it');
});

test('a newer remote delete removes the local item', async () => {
  const m = manga('8');
  library.toggleFavourite(m);
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 0 });
  library.addBookmark({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 4 });
  const { id: categoryId } = library.createCategory('Shelf');
  library.addToCategory({ mangaId: '8', categoryId });
  await syncNow();
  const later = new Date(Date.now() + 60_000).toISOString();
  serverWrite('nyora_favourite', { manga_id: '8', updated_at: later, deleted_at: later });
  serverWrite('nyora_history', { manga_id: '8', source_id: SOURCE, updated_at: later, deleted_at: later });
  serverWrite('nyora_bookmark', { id: '8:ch1:4', manga_id: '8', updated_at: later, deleted_at: later });
  serverWrite('nyora_manga_category', { manga_id: '8', category_id: categoryId, updated_at: later, deleted_at: later });
  serverWrite('nyora_category', { id: categoryId, title: 'Shelf', updated_at: later, deleted_at: later });
  await syncNow();
  assert.equal(library.isFavourite('8'), false);
  assert.equal(library.exportData().history['8'], undefined);
  assert.equal(library.bookmarks().entries.length, 0);
  assert.equal(library.categoriesForManga('8').categories.length, 0);
  assert.equal(library.categories().categories.length, 0);
  assert.ok(serverRow('nyora_favourite', '8').deleted_at, 'our older live row did not undo it');
});

test('a link removed on another device stays removed even when the local link predates timestamps', async () => {
  library.toggleFavourite(manga('9'));
  const { id: categoryId } = library.createCategory('Shelf');
  // A link written before links carried a change time.
  const data = library.exportData();
  data.categoryMembers[categoryId]['9'] = true;
  library.importData(data);
  const later = new Date(Date.now() + 60_000).toISOString();
  serverWrite('nyora_manga_category', { manga_id: '9', category_id: categoryId, updated_at: later, deleted_at: later });
  await syncNow();
  assert.ok(serverRow('nyora_manga_category', '9', categoryId).deleted_at, 'the full push did not resurrect it');
  assert.equal(library.categoriesForManga('9').categories.length, 0);
});

test('acknowledged tombstones older than the window are collected; fresh and unpushed ones are kept', async () => {
  const now = Date.now();
  const data = library.exportData();
  data.tombstones.favourites.old = { deletedAt: now - TOMBSTONE_TTL_MS - DAY, pushedAt: now - DAY, uid: 'u' };
  data.tombstones.favourites.fresh = { deletedAt: now - DAY, pushedAt: now - DAY, uid: 'u' };
  data.tombstones.history.pending = { deletedAt: now - TOMBSTONE_TTL_MS - DAY, uid: 'u', manga: manga('pending'), sourceId: SOURCE };
  library.importData(data);
  library.toggleFavourite(manga('10'));
  library.removeFavourite('10');
  server.failUpsert.add('nyora_history'); // the history tombstone cannot be delivered
  await assert.rejects(syncNow(), /down|500/);

  const t = tombs();
  assert.equal(t.favourites.old, undefined, 'acknowledged and past the window');
  assert.ok(t.favourites.fresh, 'acknowledged but recent');
  assert.ok(t.favourites['10'].pushedAt, 'just acknowledged');
  assert.ok(t.history.pending && !t.history.pending.pushedAt, 'never delivered, so kept however old');

  server.failUpsert.clear();
  await syncNow();
  assert.ok(serverRow('nyora_history', 'pending').deleted_at);
  assert.equal(tombs().history.pending, undefined, 'collected once acknowledged');
});

test('acknowledged old tombstones are also collected when the library loads', async () => {
  const now = Date.now();
  const data = library.exportData();
  data.tombstones.bookmarks.old = { deletedAt: now - TOMBSTONE_TTL_MS - DAY, pushedAt: now, uid: 'u' };
  data.tombstones.bookmarks.unpushed = { deletedAt: now - TOMBSTONE_TTL_MS - DAY, uid: 'u' };
  data.categories.gone = { id: 'gone', title: 'Gone', createdAt: 1, deletedAt: now - TOMBSTONE_TTL_MS - DAY, deletedFor: 'u', deletePushedAt: now };
  data.categories.localOnly = { id: 'localOnly', title: 'Dupe', createdAt: 1, deletedAt: now - TOMBSTONE_TTL_MS - DAY, deletedFor: '' };
  library.importData(data);
  const fresh = (await import('../web/core/library.js?reload')).default.exportData();
  assert.equal(fresh.tombstones.bookmarks.old, undefined);
  assert.ok(fresh.tombstones.bookmarks.unpushed);
  assert.equal(fresh.categories.gone, undefined);
  assert.ok(fresh.categories.localOnly, 'a deletion that never reached the server is kept, or a pull would bring it back');
});

test('no tombstone is recorded or pushed for an item the device never had', async () => {
  library.toggleFavourite(manga('11'));
  await syncNow();
  library.removeFavourite('ghost');
  library.removeHistory({ mangaId: 'ghost' });
  library.clearHistory();
  library.removeBookmark({ mangaId: 'ghost', chapterId: 'c', page: 1 });
  library.removeBookmark({ id: 'bm_404' });
  library.removeFromCategory({ mangaId: 'ghost', categoryId: 'nope' });
  library.removeFromCategory({ mangaId: '11', categoryId: 'nope' });
  library.deleteCategory('nope');
  assert.deepEqual(tombs(), { favourites: {}, history: {}, bookmarks: {}, mangaCategories: {} });
  upserts = [];
  await syncNow();
  assert.deepEqual(allPushedDeletes(), []);
  assert.equal(library.isFavourite('11'), true);
});

test('removals made signed out stay local, and another account\'s tombstones are never pushed', async () => {
  library.toggleFavourite(manga('12'));
  signOut();
  library.removeFavourite('12');
  assert.equal(tombs().favourites['12'], undefined, 'a guest removal records nothing');

  const data = library.exportData();
  data.tombstones.favourites['13'] = { deletedAt: Date.now(), uid: 'someone-else', manga: manga('13') };
  library.importData(data);
  signIn('u');
  upserts = [];
  await syncNow();
  assert.deepEqual(allPushedDeletes(), []);
  assert.equal(tombs().favourites['13'], undefined, 'dropped rather than kept forever');
});

test('duplicate-category cleanup stays local and is not pushed as a deletion', async () => {
  const a = library.createCategory('Read later').id;
  const b = library.createCategory('Read later').id;
  library.dedupeCategories();
  assert.equal(library.categories().categories.length, 1);
  upserts = [];
  await syncNow();
  assert.deepEqual(pushedDeletes('nyora_category'), []);
  assert.ok([a, b].some((id) => serverRow('nyora_category', id)?.deleted_at == null));
});

test('re-adding an item deleted on another device survives a clock running behind the server', async () => {
  server.offsetMs = 5 * 60_000; // this device is five minutes slow
  const m = manga('14');
  library.toggleFavourite(m);
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch1', page: 0 });
  await syncNow();
  const serverNowIso = new Date(Date.now() + server.offsetMs).toISOString();
  serverWrite('nyora_favourite', { manga_id: '14', updated_at: serverNowIso, deleted_at: serverNowIso });
  serverWrite('nyora_history', { manga_id: '14', source_id: SOURCE, updated_at: serverNowIso, deleted_at: serverNowIso });
  await syncNow();
  assert.equal(library.isFavourite('14'), false);

  library.toggleFavourite(m);
  library.recordHistory({ manga: m, sourceId: SOURCE, chapterId: 'ch2', page: 0 });
  await syncNow();
  assert.equal(library.isFavourite('14'), true, 'the re-add was not undone by the next pull');
  assert.equal(library.exportData().history['14'].chapterId, 'ch2');
  assert.equal(serverRow('nyora_favourite', '14').deleted_at, null);
  assert.equal(serverRow('nyora_history', '14').deleted_at, null);
});

test('another account\'s tombstones never hide this account\'s rows on pull', async () => {
  const data = library.exportData();
  const later = Date.now() + 60 * 60_000;
  data.tombstones.favourites['15'] = { deletedAt: later, pushedAt: Date.now(), uid: 'someone-else' };
  library.importData(data);
  const old = new Date(Date.now() - 60 * 60_000).toISOString();
  serverWrite('nyora_manga', { id: '15', title: 'Title 15', url: '/title/15', source_ref: `{"name":"${SOURCE}"}`, updated_at: old });
  serverWrite('nyora_favourite', { manga_id: '15', updated_at: old, deleted_at: null });
  // Signing into an account with no local data restores without pushing first.
  await restoreFromCloud();
  assert.equal(library.isFavourite('15'), true);
});

test('a legacy category link pushed to the server is still returned by a full pull', async () => {
  library.toggleFavourite(manga('16'));
  const { id: categoryId } = library.createCategory('Shelf');
  const data = library.exportData();
  data.categoryMembers[categoryId]['16'] = true;
  library.importData(data);
  await syncNow();
  const row = serverRow('nyora_manga_category', '16', categoryId);
  assert.ok(row && row.deleted_at == null);
  assert.ok(row.updated_at > '1970-01-01T00:00:00Z', 'visible to a select from the initial cutoff');
});
