import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheKeys, mangaKey, createReadingCache, createMemoryStore, autoLimitBytes, CACHE_POLICY,
} from '../web/core/reading-cache.js';

const MB = 1024 * 1024, DAY = 86400000;
const ref = { sourceId: 'data:fixture', mangaId: 'https://example.org/m/1', chapterId: 'https://example.org/m/1/c/2?sig=1' };
function harness(limitBytes = 1000) {
  let now = 1_800_000_000_000;
  const store = createMemoryStore();
  const cache = createReadingCache({ store, limitBytes, now: () => now });
  return { store, cache, advance(ms) { now += ms; } };
}

test('keys are stable coordinates, never the fetched URL', () => {
  const key = cacheKeys.page(ref, 3);
  assert.equal(key, cacheKeys.page({ ...ref }, 3));
  assert.notEqual(key, cacheKeys.page(ref, 4));
  assert.notEqual(key, cacheKeys.page({ ...ref, sourceId: 'data:other' }, 3));
  // A '|' inside an id cannot forge another coordinate.
  assert.notEqual(cacheKeys.page({ ...ref, mangaId: 'a|b' }, 1), cacheKeys.page({ ...ref, mangaId: 'a', chapterId: 'b|' + ref.chapterId }, 1));
  assert.ok(cacheKeys.list(ref).startsWith('list|'));
  assert.equal(cacheKeys.mangaOf(key), mangaKey(ref.mangaId));
  assert.equal(cacheKeys.mangaOf(cacheKeys.cover('data:fixture', ref.mangaId)), mangaKey(ref.mangaId));
  assert.throws(() => cacheKeys.page(ref, -1));
  assert.throws(() => cacheKeys.page({ sourceId: 's', mangaId: 'm' }, 0));
});

test('least recently read entries are evicted first when over the limit', async () => {
  const { cache } = harness(1000);
  await cache.put('a', 'A', 400);
  await cache.put('b', 'B', 400);
  assert.equal(await cache.get('a'), 'A'); // a is now more recent than b
  await cache.put('c', 'C', 400);
  assert.equal(await cache.has('b'), false);
  assert.equal(await cache.get('a'), 'A');
  assert.equal(await cache.get('c'), 'C');
  const usage = await cache.usage();
  assert.ok(usage.bytes <= 1000);
  assert.equal(usage.entries, 2);
});

test('an entry larger than the whole cache is refused rather than evicting everything', async () => {
  const { cache } = harness(1000);
  await cache.put('a', 'A', 300);
  assert.equal(await cache.put('huge', 'H', 1001), false);
  assert.equal(await cache.has('a'), true);
});

test('the index survives a reload and clear empties it', async () => {
  const { store, cache } = harness(1000);
  await cache.put('a', 'A', 100);
  const reopened = createReadingCache({ store, limitBytes: 1000 });
  assert.equal(await reopened.get('a'), 'A');
  assert.deepEqual(await reopened.usage(), { bytes: 100, entries: 1, limitBytes: 1000 });
  await reopened.clear();
  assert.equal(await reopened.get('a'), null);
  assert.equal((await reopened.usage()).bytes, 0);
});

test('an offline reopen is a cache hit with no network involved', async () => {
  const { cache } = harness(10 * MB);
  await cache.put(cacheKeys.list(ref), { pages: [{ url: 'https://cdn/1.jpg' }] }, 50);
  await cache.put(cacheKeys.page(ref, 0), { bytes: new ArrayBuffer(8), type: 'image/png' }, 8);
  assert.deepEqual((await cache.get(cacheKeys.list(ref))).pages, [{ url: 'https://cdn/1.jpg' }]);
  assert.equal((await cache.get(cacheKeys.page(ref, 0))).type, 'image/png');
});

test('the automatic size follows the room the device has, within fixed bounds', () => {
  assert.equal(autoLimitBytes({}), CACHE_POLICY.fallbackBytes);
  assert.equal(autoLimitBytes({ quota: 0 }), CACHE_POLICY.fallbackBytes);
  // A large quota is capped at the fixed maximum.
  assert.equal(autoLimitBytes({ quota: 500 * 1024 * MB, usage: 0 }), CACHE_POLICY.maxBytes);
  // A mid-sized one gets its share.
  assert.equal(autoLimitBytes({ quota: 4000 * MB, usage: 0 }), Math.floor(4000 * MB * 0.2));
  // A nearly full device never gives the cache more than half of what is free.
  assert.equal(autoLimitBytes({ quota: 1000 * MB, usage: 900 * MB }), 50 * MB);
  // A modest one still gets the floor.
  assert.equal(autoLimitBytes({ quota: 400 * MB, usage: 0 }), CACHE_POLICY.minBytes);
  // The cache's own bytes count as room: it can always keep what it has.
  assert.ok(autoLimitBytes({ quota: 1000 * MB, usage: 900 * MB, ours: 300 * MB }) > autoLimitBytes({ quota: 1000 * MB, usage: 900 * MB }));
});

test('a smaller automatic limit evicts down to it', async () => {
  const { cache } = harness(1000);
  for (const key of ['a', 'b', 'c', 'd']) await cache.put(key, key, 200);
  await cache.setLimit(500);
  const usage = await cache.usage();
  assert.ok(usage.bytes <= 500);
  assert.equal(await cache.has('d'), true);
  assert.equal(await cache.has('a'), false);
});

test('entries not read for 30 days expire', async () => {
  const h = harness(10 * MB);
  await h.cache.put('old', 'O', 10);
  h.advance(20 * DAY);
  await h.cache.put('recent', 'R', 10);
  h.advance(11 * DAY);
  const gone = await h.cache.sweep();
  assert.deepEqual(gone, ['old']);
  assert.equal(await h.cache.has('recent'), true);
});

test('reading an entry keeps it from expiring', async () => {
  const h = harness(10 * MB);
  await h.cache.put('a', 'A', 10);
  h.advance(29 * DAY);
  await h.cache.get('a');
  h.advance(29 * DAY);
  assert.deepEqual(await h.cache.sweep(), []);
});

test('preloaded chapters nobody opened expire sooner; opening one keeps it', async () => {
  const h = harness(10 * MB);
  await h.cache.put('unread', 'U', 10, { preload: true });
  await h.cache.put('opened', 'O', 10, { preload: true });
  // A preload looking at its own work doesn't count as reading it.
  await h.cache.get('unread', { preload: true });
  await h.cache.get('opened');
  h.advance(4 * DAY);
  assert.deepEqual(await h.cache.sweep(), ['unread']);
  assert.equal(await h.cache.has('opened'), true);
});

test('pages of titles no longer in the library or history are dropped after a grace period', async () => {
  const h = harness(10 * MB);
  const other = { ...ref, mangaId: 'https://example.org/m/2' };
  await h.cache.put(cacheKeys.page(ref, 0), 'kept', 10);
  await h.cache.put(cacheKeys.page(other, 0), 'orphan', 10);
  const keep = new Set([mangaKey(ref.mangaId)]);
  // Just read: an incognito read or a history write still pending keeps its pages a while.
  assert.deepEqual(await h.cache.sweep({ keep }), []);
  h.advance(2 * DAY);
  assert.deepEqual(await h.cache.sweep({ keep }), [cacheKeys.page(other, 0)]);
  assert.equal(await h.cache.has(cacheKeys.page(ref, 0)), true);
});

test('a quota error on write evicts the oldest quarter and retries silently', async () => {
  const base = createMemoryStore();
  let full = false;
  const store = { ...base, async put(key, value, row) {
    if (full) { full = false; throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' }); }
    return base.put(key, value, row);
  } };
  let now = 1;
  const cache = createReadingCache({ store, limitBytes: 10 * MB, now: () => now++ });
  for (const key of ['a', 'b', 'c', 'd']) await cache.put(key, key, 100);
  full = true;
  assert.equal(await cache.put('e', 'E', 100), true);
  assert.equal(await cache.has('a'), false, 'the oldest entry made room');
  assert.equal(await cache.get('e'), 'E');
  assert.equal(await cache.has('d'), true);
});

test('a device that stays full refuses the write without throwing', async () => {
  const base = createMemoryStore();
  const store = { ...base, async put() { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); } };
  const cache = createReadingCache({ store, limitBytes: 10 * MB });
  assert.equal(await cache.put('a', 'A', 10), false);
});
