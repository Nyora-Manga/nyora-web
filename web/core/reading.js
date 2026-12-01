// core/reading.js — the app's one reading pipeline (core/reading-pipeline.js), wired to this
// host: the browser's IndexedDB cache and image fetcher, or the host's own backend when it
// supplies platform.readingCache (the desktop keeps its cache on disk in the main process).
//
// It also keeps the cache tidy without anyone asking: shortly after start-up, after every so
// many writes, and when history changes, an idle-time maintain() expires what nobody will read
// again and resizes the cache to the room the device has.

import { api } from './api.js';
import { platform } from './platform.js';
import library from './library.js';
import { createReadingCache, createIdbStore, createMemoryStore, mangaKey, CACHE_POLICY } from './reading-cache.js';
import { createReadingPipeline, createBrowserBackend, createImageFetcher } from './reading-pipeline.js';

let shared = null;

function browserBackend() {
  const store = typeof indexedDB !== 'undefined' ? createIdbStore() : createMemoryStore();
  const cache = createReadingCache({ store, limitBytes: CACHE_POLICY.fallbackBytes });
  const estimate = globalThis.navigator?.storage?.estimate ? () => navigator.storage.estimate() : null;
  return createBrowserBackend({ cache, estimate, fetchBytes: createImageFetcher({ proxyUrl: (url, headers) => api.imageUrl(url, headers) }) });
}

export function readingPipeline() {
  if (!shared) {
    shared = createReadingPipeline({
      backend: countWrites(platform.readingCache || browserBackend()),
      loadPages: (ref) => api.pages(ref.sourceId, ref.chapterId),
    });
  }
  return shared;
}

// The titles whose pages are worth keeping: everything in the library or reading history.
export function keptTitles() {
  const keep = new Set();
  const add = (manga) => { if (manga && manga.url) keep.add(mangaKey(manga.url)); };
  try { for (const entry of library.history().entries || []) add(entry.manga || { url: entry.mangaUrl }); } catch { /* none */ }
  try { for (const manga of library.favourites().entries || []) add(manga.manga || manga); } catch { /* none */ }
  return keep;
}

let cleanupTimer = null;
let cleaning = null;
// Run maintenance when the app is idle, at most one at a time. Never blocks reading: it waits
// for an idle period and its work is a few small deletes.
export function scheduleReadingCleanup(delay = 2000) {
  if (cleanupTimer || typeof setTimeout !== 'function') return;
  cleanupTimer = setTimeout(() => {
    cleanupTimer = null;
    const run = () => {
      if (cleaning) return;
      cleaning = readingPipeline().maintain({ keep: keptTitles() }).catch(() => {}).finally(() => { cleaning = null; });
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 30000 });
    else run();
  }, delay);
}

// Every 100 images kept, look again: preloading many chapters is when the cache grows fastest.
// A backend's methods are closures over its own state, so a copy with a wrapped store() works.
function countWrites(backend) {
  let writes = 0;
  return {
    ...backend,
    async store(...args) {
      const result = await backend.store(...args);
      if (++writes % 100 === 0) scheduleReadingCleanup();
      return result;
    },
  };
}

// Empty the reading cache (Settings' clear and erase controls). Downloads are not touched.
export async function clearReadingCache() {
  await readingPipeline().clear();
}
