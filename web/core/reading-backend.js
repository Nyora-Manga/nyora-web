// core/reading-backend.js — the reading cache's storage and network in a browser: IndexedDB
// (core/reading-cache.js) and fetches straight from the CDN or through the image proxy.
// A host that keeps the cache itself replaces this whole module with one exporting the same
// readingBackend(): the desktop's native bridge keeps it on disk in its main process, and its
// bundle must carry no browser storage code at all.
import { api } from './api.js';
import { createReadingCache, createIdbStore, createMemoryStore, CACHE_POLICY } from './reading-cache.js';
import { createBrowserBackend, createImageFetcher } from './reading-pipeline.js';

export function readingBackend() {
  const store = typeof indexedDB !== 'undefined' ? createIdbStore() : createMemoryStore();
  const cache = createReadingCache({ store, limitBytes: CACHE_POLICY.fallbackBytes });
  const estimate = globalThis.navigator?.storage?.estimate ? () => navigator.storage.estimate() : null;
  return createBrowserBackend({ cache, estimate, fetchBytes: createImageFetcher({ proxyUrl: (url, headers) => api.imageUrl(url, headers) }) });
}
