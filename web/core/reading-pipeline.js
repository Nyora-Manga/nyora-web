// core/reading-pipeline.js — how the reader gets its pages: from the reading cache when it can,
// from the network when it must, and ahead of time when the reader will want them next.
//
//   chapterPages(ref)      the chapter's page list. A list read before opens at once from the
//                          cache (and offline), then revalidates in the background.
//   page(chapter, i)       one page as a displayable URL: cached, or fetched in the foreground
//                          lane with automatic retries, then cached.
//   warm(chapter, pages)   fetch pages into the cache without displaying them (the rest of the
//                          chapter, ahead of the reader).
//   preload(refs)          page lists and images for the next chapters, in the background lane,
//                          paused on a constrained connection and cancelled with its signal.
//   cover(sourceId, manga) a cover, cached under the manga rather than its (expiring) URL.
//
// The storage and the network underneath are a backend with one contract, so the browser and
// a host keep their own: the browser's is createBrowserBackend below (IndexedDB + fetch, built
// by core/reading-backend.js), the desktop's lives in its main process and replaces that module.
//
//   open(key)                       -> display URL | null   reference-counted; close(key) drops it
//   close(key)
//   store(key, url, headers, {signal, preload})              fetch the image and keep it
//   has(keys)                       -> Set of the keys that are cached
//   getList(key, {preload}) -> pages | null,  putList(key, pages, {preload})
//   maintain({ keep })              expire old, preloaded-but-unread and orphaned entries and
//                                   resize to the room the device has; `keep` is the set of
//                                   mangaKey()s in the library or history
//   usage() -> { bytes, entries, limitBytes },  clear()
// `preload` marks what was fetched ahead of the reader and not yet read: it expires sooner.
// Nobody configures any of it; core/reading.js runs maintain() when the app is idle.

import { cacheKeys, autoLimitBytes } from './reading-cache.js';
import {
  createScheduler, withRetry, isAbort, abortError, constrainedConnection,
  FOREGROUND_RETRY_DELAYS, BACKGROUND_RETRY_DELAYS,
} from './reading-scheduler.js';

export const PRELOAD_CHOICES = Object.freeze([0, 1, 3, 5, 10]);
export const DEFAULT_PRELOAD_CHAPTERS = 1;

// The reader's "Preload next chapters" count. An older profile only has the prefetch switch:
// off means none, on means the default.
export function preloadCount(readerPrefs = {}, mangaPrefs = {}) {
  if (mangaPrefs && mangaPrefs.prefetch === false) return 0;
  const value = Number(readerPrefs.preloadChapters);
  if (PRELOAD_CHOICES.includes(value)) return value;
  return readerPrefs.prefetch === false ? 0 : DEFAULT_PRELOAD_CHAPTERS;
}

// Only what a page list needs to be read again: JSON-safe, no functions or DOM.
function storablePages(pages) {
  return (pages || []).map((page) => (typeof page === 'string' ? { url: page } : JSON.parse(JSON.stringify(page))));
}

// Page priorities: lower runs first. Visible pages, then pages ahead in this chapter by
// distance, then each preloaded chapter in reading order.
// How many pages past the one on screen are kept warm. A rolling window, not the whole chapter:
// a long chapter opened on a phone must not become a burst of every page at once.
export const AHEAD_PAGES = Object.freeze({ wide: 10, narrow: 5 });
export function aheadWindow(current, total, size) {
  const out = [];
  for (let i = current + 1; i <= current + size && i < total; i++) out.push(i);
  return out;
}

export const PRIORITY = Object.freeze({ visible: 0, ahead: 10, cover: 5, chapter: 10000 });

export function createReadingPipeline({
  backend, loadPages, scheduler = createScheduler(),
  constrained = () => constrainedConnection(),
  retry = {},
} = {}) {
  if (!backend || typeof loadPages !== 'function') throw new Error('The reading pipeline needs a backend and a page loader.');
  const inflight = new Map(); // cache key -> { handle, promise, listeners }

  // A chapter as the pipeline reads it: its pages, their cache keys and — when the list came
  // from the cache — a single background revalidation whose fresh URLs replace stale ones.
  function chapter(ref, pages, { stale = false } = {}) {
    const ctx = { ref, pages, stale, key: (index) => cacheKeys.page(ref, index) };
    let revalidating = null;
    ctx.revalidate = () => {
      if (!ctx.stale) return Promise.resolve(ctx.pages);
      if (!revalidating) {
        revalidating = Promise.resolve().then(() => loadPages(ref)).then(async (data) => {
          const fresh = (data && data.pages) || [];
          if (!fresh.length) return ctx.pages;
          // The same chapter with a different page count was re-uploaded: keep what is on
          // screen for this visit and let the next open read the new list.
          if (fresh.length === ctx.pages.length) { ctx.pages = fresh; ctx.stale = false; }
          await backend.putList(cacheKeys.list(ref), storablePages(fresh)).catch(() => {});
          return ctx.pages;
        }).catch(() => { revalidating = null; return ctx.pages; });
      }
      return revalidating;
    };
    // The URL to fetch page `index` with. After a failed attempt on a cached list, wait for
    // the revalidated one: its URLs may be fresh where the stored ones had expired.
    ctx.source = async (index, attempt) => {
      if (attempt > 0 && ctx.stale) await ctx.revalidate();
      const page = ctx.pages[index];
      if (!page) throw new Error(`Page ${index + 1} is not in this chapter.`);
      return typeof page === 'string' ? { url: page, headers: undefined } : { url: page.url, headers: page.headers };
    };
    return ctx;
  }

  async function chapterPages(ref, { signal, preload = false } = {}) {
    const listKey = cacheKeys.list(ref);
    let cached = null;
    try { cached = await backend.getList(listKey, { preload }); } catch { cached = null; }
    if (signal?.aborted) throw abortError();
    if (Array.isArray(cached) && cached.length) {
      const ctx = chapter(ref, cached, { stale: true });
      ctx.revalidate();
      return ctx;
    }
    const data = await loadPages(ref);
    if (signal?.aborted) throw abortError();
    const pages = (data && data.pages) || [];
    if (pages.length) await backend.putList(listKey, storablePages(pages), { preload }).catch(() => {});
    return chapter(ref, pages);
  }

  // Fetch one image into the cache, at most once at a time per key. A later caller joins the
  // fetch already under way; a foreground caller promotes a queued background one.
  function fetchInto(ctx, index, { priority, background, signal, onStatus }) {
    const key = ctx.key(index);
    const existing = inflight.get(key);
    if (existing) {
      if (onStatus) existing.listeners.add(onStatus);
      if (!background) existing.handle.promote(priority);
      return existing.promise;
    }
    const listeners = new Set(onStatus ? [onStatus] : []);
    const status = (state) => { for (const listener of listeners) { try { listener(state); } catch { /* a view's problem */ } } };
    const entry = { listeners };
    entry.handle = scheduler.schedule({
      priority, background, signal,
      run: (taskSignal) => withRetry(async (attempt) => {
        const { url, headers } = await ctx.source(index, attempt);
        await backend.store(key, url, headers, { signal: taskSignal, preload: background });
      }, {
        // A promoted background fetch keeps its shorter schedule; the reader's own fallback
        // and auto-reload take over from there.
        delays: background ? (retry.background || BACKGROUND_RETRY_DELAYS) : (retry.foreground || FOREGROUND_RETRY_DELAYS),
        signal: taskSignal, onStatus: status, ...(retry.options || {}),
      }),
    });
    entry.promise = entry.handle.promise.finally(() => { if (inflight.get(key) === entry) inflight.delete(key); });
    inflight.set(key, entry);
    return entry.promise;
  }

  async function page(ctx, index, { priority = PRIORITY.visible, signal, onStatus } = {}) {
    const key = ctx.key(index);
    let url = await backend.open(key);
    if (url) return url;
    for (let round = 0; ; round++) {
      try {
        await fetchInto(ctx, index, { priority, background: false, signal, onStatus });
        break;
      } catch (error) {
        // We joined a preload that was cancelled underneath us: fetch it for ourselves.
        if (isAbort(error) && !signal?.aborted && round === 0) continue;
        throw error;
      }
    }
    if (signal?.aborted) throw abortError();
    url = await backend.open(key);
    if (!url) throw new Error(`Page ${index + 1} could not be kept.`);
    return url;
  }

  async function warm(ctx, indices, { background = false, priority = PRIORITY.ahead, signal } = {}) {
    const wanted = indices.filter((index) => index >= 0 && index < ctx.pages.length);
    const keys = wanted.map((index) => ctx.key(index));
    let have;
    try { have = await backend.has(keys); } catch { have = new Set(); }
    if (signal?.aborted) return [];
    const missing = wanted.filter((_, n) => !have.has(keys[n]));
    return Promise.allSettled(missing.map((index, n) =>
      fetchInto(ctx, index, { priority: priority + n, background, signal })));
  }

  // Preload `refs` (the next chapters, in reading order). Each chapter's list and images queue
  // in the background lane behind the one before it. Stops early on a constrained connection.
  // `onChapter(ctx)` hears each chapter as soon as its page list is in, before its images.
  async function preload(refs, { signal, onChapter } = {}) {
    const results = [];
    for (let n = 0; n < refs.length; n++) {
      if (signal?.aborted) break;
      if (constrained()) { results.push({ ref: refs[n], skipped: 'constrained' }); break; }
      const base = PRIORITY.chapter * (n + 1);
      let ctx;
      try {
        ctx = await scheduler.schedule({ background: true, priority: base, signal, run: () => chapterPages(refs[n], { signal, preload: true }) }).promise;
      } catch (error) {
        if (isAbort(error)) break;
        results.push({ ref: refs[n], error });
        continue;
      }
      try { onChapter?.(ctx); } catch { /* the reader's problem */ }
      const all = ctx.pages.map((_, index) => index);
      results.push({ ref: refs[n], ctx, done: warm(ctx, all, { background: true, priority: base + 1, signal }) });
    }
    await Promise.allSettled(results.map((result) => result.done));
    return results;
  }

  async function cover(sourceId, manga, { headers, signal } = {}) {
    const mangaId = manga && manga.url;
    const candidates = [...new Set([manga && manga.coverUrl, manga && manga.largeCoverUrl].filter(Boolean))];
    if (!sourceId || !mangaId) return null;
    const key = cacheKeys.cover(sourceId, mangaId);
    const hit = await backend.open(key);
    if (hit || !candidates.length) return hit ? { key, url: hit } : null;
    const ctx = { key: () => key, source: async (_index, attempt) => ({ url: candidates[Math.min(attempt, candidates.length - 1)], headers }) };
    try {
      await fetchInto(ctx, 0, { priority: PRIORITY.cover, background: false, signal });
    } catch (error) {
      if (isAbort(error)) throw error;
      return null;
    }
    const url = await backend.open(key);
    return url ? { key, url } : null;
  }

  return {
    chapterPages, page, warm, preload, cover,
    release: (key) => { try { backend.close(key); } catch { /* nothing held */ } },
    usage: () => backend.usage(),
    clear: () => backend.clear(),
    maintain: (options) => backend.maintain(options),
    scheduler,
  };
}

// ---- the browser backend ----------------------------------------------------

// `cache` is a createReadingCache; `fetchBytes(url, headers, signal)` -> { bytes, type }.
// Display URLs are object URLs, counted by key and revoked when the last holder closes them.
// When the cache cannot keep an image (storage full, a private window) it is held in memory for
// this visit instead, a handful at a time, so reading still works.
// `estimate()` -> { quota, usage } sizes the cache (navigator.storage.estimate in a browser).
export function createBrowserBackend({ cache, fetchBytes, estimate = null, objectUrls = globalThis.URL, memory = 24 }) {
  const open = new Map();    // key -> { url, count }
  const unsaved = new Map(); // key -> Blob that could not be persisted
  const toBlob = (value) => (value instanceof Blob ? value : new Blob([value.bytes], { type: value.type || 'image/jpeg' }));
  return {
    async open(key) {
      const held = open.get(key);
      if (held) { held.count++; return held.url; }
      let blob = unsaved.get(key) || null;
      if (!blob) {
        let value = null;
        try { value = await cache.get(key); } catch { value = null; }
        if (value && (value instanceof Blob || value.bytes)) blob = toBlob(value);
      }
      if (!blob) return null;
      const again = open.get(key);
      if (again) { again.count++; return again.url; }
      const url = objectUrls.createObjectURL(blob);
      open.set(key, { url, count: 1 });
      return url;
    },
    close(key) {
      const held = open.get(key);
      if (!held || --held.count > 0) return;
      open.delete(key);
      // An <img> that is being released may still be decoding from it; give it a moment.
      setTimeout(() => objectUrls.revokeObjectURL(held.url), 1000);
    },
    async store(key, url, headers, { signal, preload = false } = {}) {
      const { bytes, type } = await fetchBytes(url, headers, signal);
      let kept = false;
      try { kept = await cache.put(key, { bytes, type }, bytes.byteLength, { preload }); } catch { kept = false; }
      if (!kept) {
        unsaved.set(key, new Blob([bytes], { type }));
        while (unsaved.size > memory) unsaved.delete(unsaved.keys().next().value);
      }
    },
    has: (keys) => cache.hasMany(keys),
    async getList(key, { preload = false } = {}) {
      const value = await cache.get(key, { preload });
      return value && Array.isArray(value.pages) ? value.pages : null;
    },
    async putList(key, pages, { preload = false } = {}) {
      const value = { pages };
      await cache.put(key, value, JSON.stringify(value).length * 2, { preload });
    },
    async maintain({ keep } = {}) {
      if (estimate) {
        try {
          const room = await estimate();
          const { bytes } = await cache.usage();
          await cache.setLimit(autoLimitBytes({ quota: room?.quota, usage: room?.usage, ours: bytes }));
        } catch { /* keep the current size */ }
      }
      return cache.sweep({ keep });
    },
    usage: () => cache.usage(),
    async clear() { unsaved.clear(); await cache.clear(); },
  };
}

// The browser's image fetch: the CDN itself when it allows cross-origin reads, otherwise the
// helper's /image proxy, which adds the source Referer the CDN expects. A host that refused a
// direct read once is sent through the proxy for the rest of the visit.
export function createImageFetcher({ proxyUrl, fetchImpl = (...args) => globalThis.fetch(...args) }) {
  const proxied = new Set();
  async function read(response) {
    if (!response.ok) throw new Error(`The image server returned HTTP ${response.status}`);
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    // A challenge page or an error document is not a page image.
    if (/^(text\/|application\/(json|xml))/.test(type)) throw new Error('The image server returned a web page instead of an image.');
    const bytes = await response.arrayBuffer();
    if (!bytes.byteLength) throw new Error('The image server returned an empty image.');
    return { bytes, type: type.startsWith('image/') ? type : 'image/jpeg' };
  }
  return async function fetchBytes(raw, headers, signal) {
    const value = String(raw || '').trim();
    if (!value) throw new Error('This page has no image.');
    if (/^(data|blob):/i.test(value)) return read(await fetchImpl(value, { signal }));
    const url = value.startsWith('//') ? 'https:' + value : value;
    let host = '';
    try { host = new URL(url, globalThis.location?.href).host; } catch { /* relative: same origin */ }
    const viaProxy = url.includes('/image?u=') || url.startsWith('/');
    if (!viaProxy && host && !proxied.has(host)) {
      try {
        return await read(await fetchImpl(url, { signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }));
      } catch (error) {
        if (isAbort(error) || signal?.aborted) throw error;
        proxied.add(host);
      }
    }
    const target = url.startsWith('/') ? url : proxyUrl(url, headers);
    return read(await fetchImpl(target, { signal, credentials: 'omit', cache: 'no-store' }));
  };
}
