// core/reading-cache.js — the reading cache: page images, chapter page lists and covers the
// reader has fetched, kept on this device under stable keys so a chapter read before reopens
// instantly, and offline.
//
// Keys never contain a fetched URL. Page URLs are often signed and expire, and the desktop's
// carry a per-launch capability, so an image is identified by where it sits in the catalogue:
// source + manga + chapter + page index (see cacheKeys).
//
// The cache looks after itself: its size follows the room the device has, entries expire when
// nobody reads them, and the least recently read go first when it is full. It is separate from
// Downloads (core/downloads.js): a completed download lives in its own store and is never
// evicted or cleared from here.
//
// This module is storage only. core/reading-pipeline.js decides what to fetch, and when.

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

// How the cache looks after itself. Nobody configures it.
export const CACHE_POLICY = Object.freeze({
  maxBytes: 2048 * MB,        // never more than this, however much room the device has
  minBytes: 128 * MB,         // nor less, unless the device has less than that to give
  quotaShare: 0.2,            // of the storage the browser (or disk) offers
  fallbackBytes: 512 * MB,    // when the device can't say how much room it has
  expireAfter: 30 * DAY,      // an entry not read for this long goes
  preloadExpireAfter: 3 * DAY, // a preloaded chapter nobody opened goes sooner
  orphanGrace: DAY,           // a title just read keeps its pages a while even if not in history
});

// The automatic size: a share of what the device offers, within fixed bounds. `quota` and
// `usage` are bytes as navigator.storage.estimate() reports them (on the desktop, free disk
// space as `quota` and the cache's own size as `usage`). `ours` is the cache's current size,
// which counts as available because it is ours to give back.
export function autoLimitBytes({ quota, usage = 0, ours = 0 } = {}, policy = CACHE_POLICY) {
  const offered = Number(quota);
  if (!Number.isFinite(offered) || offered <= 0) return policy.fallbackBytes;
  const free = Math.max(0, offered - Math.max(0, Number(usage) || 0)) + Math.max(0, Number(ours) || 0);
  const share = Math.floor(Math.min(offered * policy.quotaShare, free * 0.5));
  // The floor never takes more than half of what is free either.
  return Math.max(Math.min(policy.minBytes, Math.floor(free * 0.5)), Math.min(policy.maxBytes, share));
}

const part = (value) => encodeURIComponent(String(value ?? ''));
function chapterPart(ref) {
  if (!ref || !ref.sourceId || !ref.mangaId || !ref.chapterId) throw new Error('A cache key needs a source, manga and chapter.');
  return `${part(ref.sourceId)}|${part(ref.mangaId)}|${part(ref.chapterId)}`;
}

// ref = { sourceId, mangaId, chapterId }: the source id, the manga's URL and the chapter's URL
// as the source reports them. They are stable across sessions, devices and helper restarts.
export const cacheKeys = Object.freeze({
  page(ref, index) {
    if (!Number.isInteger(index) || index < 0) throw new Error('A page key needs a page index.');
    return `page|${chapterPart(ref)}|${index}`;
  },
  list: (ref) => `list|${chapterPart(ref)}`,
  cover(sourceId, mangaId) {
    if (!sourceId || !mangaId) throw new Error('A cover key needs a source and manga.');
    return `cover|${part(sourceId)}|${part(mangaId)}`;
  },
  // The title a key belongs to, as mangaKey() builds it from a library entry. Only the manga's
  // URL: source ids have had more than one spelling over time, and a mismatch here would expire
  // pages the reader still wants.
  mangaOf(key) {
    const [, source, manga] = String(key).split('|');
    return source && manga ? manga : '';
  },
});
export const mangaKey = (mangaUrl) => part(mangaUrl);

export const isQuotaError = (error) => !!error && (error.name === 'QuotaExceededError'
  || error.code === 22 || error.code === 1014 || /quota|storage.*full|no space/i.test(String(error.message || '')));

// ---- the bounded store ---------------------------------------------------
//
// `store` is the persistence underneath, all async:
//   load()                  -> [{ key, size, usedAt, preloaded }]   every entry's bookkeeping
//   get(key)                -> value | undefined
//   put(key, value, meta)                                 value and its bookkeeping together
//   touch(key, meta)                                      bookkeeping only
//   delete(keys)
//   clear()
// createIdbStore (IndexedDB) and createMemoryStore are the two this module provides.
//
// Entries leave in three ways, none of them asked of the user:
//   - over the size limit, least recently read first (after every write);
//   - sweep(): not read for expireAfter, preloaded and never opened for preloadExpireAfter,
//     or belonging to a title that is no longer in the library or history;
//   - a quota error on write: a quarter of the cache goes, oldest first, and the write is
//     tried once more.
export function createReadingCache({ store, limitBytes = CACHE_POLICY.fallbackBytes, now = () => Date.now(), policy = CACHE_POLICY }) {
  let index = null;      // key -> { size, usedAt, preloaded }
  let total = 0;
  let loading = null;
  let limit = limitBytes;
  let clock = 0;

  // Two writes in the same millisecond must still order: LRU is by use, not by wall time.
  const stamp = () => { clock = Math.max(now(), clock + 1); return clock; };
  const row = (key, meta) => ({ key, size: meta.size, usedAt: meta.usedAt, ...(meta.preloaded ? { preloaded: true } : {}) });

  async function ready() {
    if (index) return;
    if (!loading) {
      loading = (async () => {
        const next = new Map();
        let sum = 0;
        for (const entry of await store.load()) {
          if (!entry || typeof entry.key !== 'string') continue;
          const size = Math.max(0, Number(entry.size) || 0);
          next.set(entry.key, { size, usedAt: Number(entry.usedAt) || 0, preloaded: entry.preloaded === true });
          sum += size;
        }
        index = next; total = sum;
      })().finally(() => { loading = null; });
    }
    await loading;
  }

  async function drop(keys) {
    const gone = [];
    for (const key of keys) {
      const meta = index.get(key);
      if (!meta) continue;
      index.delete(key); total -= meta.size; gone.push(key);
    }
    if (gone.length) await store.delete(gone);
    return gone;
  }

  // Least recently read first until the total is at `target`. `keep` (the entry just written)
  // is never evicted by its own write.
  function oldestUntil(target, keep) {
    const order = [...index].filter(([key]) => key !== keep).sort((a, b) => a[1].usedAt - b[1].usedAt);
    const out = [];
    let left = total;
    for (const [key, meta] of order) {
      if (left <= target) break;
      out.push(key); left -= meta.size;
    }
    return out;
  }

  // Over the limit: evict to 90% of it, so a long read doesn't evict on every single page.
  async function evict(keep) {
    if (total <= limit) return [];
    return drop(oldestUntil(Math.floor(limit * 0.9), keep));
  }

  async function write(key, value, meta) {
    try {
      await store.put(key, value, row(key, meta));
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      // The device is out of room: give back a quarter of the cache and try once more.
      await drop(oldestUntil(Math.floor(total * 0.75), key));
      await store.put(key, value, row(key, meta));
    }
  }

  return {
    async has(key) { await ready(); return index.has(key); },
    // Which of these keys are cached, without reading any of them.
    async hasMany(keys) { await ready(); return new Set(keys.filter((key) => index.has(key))); },
    // Read an entry. `{ preload: true }` reads it on a preload's behalf, which neither counts as
    // reading it nor clears its preloaded mark.
    async get(key, { preload = false } = {}) {
      await ready();
      const meta = index.get(key);
      if (!meta) return null;
      const value = await store.get(key);
      if (value === undefined || value === null) {
        // The bookkeeping outlived its value (a cleared site, a failed write): forget it.
        await drop([key]);
        return null;
      }
      if (!preload) {
        meta.usedAt = stamp(); meta.preloaded = false;
        store.touch(key, row(key, meta)).catch(() => {});
      }
      return value;
    },
    // Keep a value. `{ preload: true }` marks it as fetched ahead of the reader; reading it
    // later clears the mark. Returns false when it could not be kept (larger than the whole
    // cache, or the device is full even after making room).
    async put(key, value, size, { preload = false } = {}) {
      await ready();
      const bytes = Math.max(0, Number(size) || 0);
      if (bytes > limit) return false;
      const prior = index.get(key);
      const meta = { size: bytes, usedAt: stamp(), preloaded: preload && (!prior || prior.preloaded) };
      try { await write(key, value, meta); } catch (error) { if (isQuotaError(error)) return false; throw error; }
      if (index.get(key)) total -= index.get(key).size;
      index.set(key, meta);
      total += bytes;
      await evict(key);
      return true;
    },
    async delete(key) { await ready(); await drop([key]); },
    // Expire what nobody will read again. `keep` is the set of mangaKey()s still in the library
    // or history; omit it to skip that check. Returns the keys removed.
    async sweep({ keep } = {}) {
      await ready();
      const at = now();
      const stale = [];
      for (const [key, meta] of index) {
        const age = at - meta.usedAt;
        if (age > policy.expireAfter) stale.push(key);
        else if (meta.preloaded && age > policy.preloadExpireAfter) stale.push(key);
        else if (keep && age > policy.orphanGrace && !keep.has(cacheKeys.mangaOf(key))) stale.push(key);
      }
      const gone = await drop(stale);
      return gone.concat(await evict(null));
    },
    async usage() {
      await ready();
      return { bytes: total, entries: index.size, limitBytes: limit };
    },
    async setLimit(bytes) {
      await ready();
      limit = Math.max(0, Number(bytes) || 0);
      return evict(null);
    },
    async clear() {
      await store.clear();
      index = new Map(); total = 0;
    },
  };
}

// ---- persistence ----------------------------------------------------------

export function createMemoryStore() {
  const values = new Map(), meta = new Map();
  return {
    async load() { return [...meta.values()].map((row) => ({ ...row })); },
    async get(key) { return values.get(key); },
    async put(key, value, row) { values.set(key, value); meta.set(key, { ...row }); },
    async touch(key, row) { if (meta.has(key)) meta.set(key, { ...row }); },
    async delete(keys) { for (const key of keys) { values.delete(key); meta.delete(key); } },
    async clear() { values.clear(); meta.clear(); },
  };
}

// IndexedDB: values and their bookkeeping in two object stores, so loading the index never
// reads an image. Images are stored as { type, bytes } rather than a Blob, which some Safari
// versions cannot keep in IndexedDB.
export function createIdbStore(name = 'nyora-reading-cache') {
  let opening = null;
  function db() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains('values')) database.createObjectStore('values');
          if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta', { keyPath: 'key' });
        };
        request.onsuccess = () => {
          const database = request.result;
          // Another tab upgrading the schema: step aside and reopen next time.
          database.onversionchange = () => { database.close(); opening = null; };
          resolve(database);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('The reading cache is open in an older tab.'));
      }).catch((error) => { opening = null; throw error; });
    }
    return opening;
  }
  async function tx(stores, mode, work) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, mode);
      let result;
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Reading cache write was aborted.'));
      result = work(transaction);
    });
  }
  const read = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return {
    async load() {
      const database = await db();
      return read(database.transaction('meta').objectStore('meta').getAll());
    },
    async get(key) {
      const database = await db();
      return read(database.transaction('values').objectStore('values').get(key));
    },
    put: (key, value, row) => tx(['values', 'meta'], 'readwrite', (t) => {
      t.objectStore('values').put(value, key);
      t.objectStore('meta').put(row);
    }),
    touch: (key, row) => tx('meta', 'readwrite', (t) => { t.objectStore('meta').put(row); }),
    delete: (keys) => tx(['values', 'meta'], 'readwrite', (t) => {
      for (const key of keys) { t.objectStore('values').delete(key); t.objectStore('meta').delete(key); }
    }),
    clear: () => tx(['values', 'meta'], 'readwrite', (t) => {
      t.objectStore('values').clear(); t.objectStore('meta').clear();
    }),
  };
}
