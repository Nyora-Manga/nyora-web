# Reading pipeline: cache, preload and automatic reload

How the reader gets its pages, why it used to refetch, and what replaced it.

## What it did before

| Question | Answer |
| --- | --- |
| Prefetch within a chapter | The page window (`screens/reader/page-window.js`) keeps the current page and one on either side decoded. Nothing further ahead was fetched, so fast scrolling outran the network. |
| Prefetch of the next chapter | Only its **page list**, and only near the end of the chapter, held in an in-memory `Map` of three lists. No images. The list was gone after a reload. |
| HTTP / service worker cache | `sw.js` cached `<img>` loads in Cache Storage **by URL**, refreshed every 24 hours, under a cache name carrying the app version, so every deploy wiped it. Signed page URLs change on each page-list fetch, so a re-read was a cache miss even within the day. Opaque CDN responses can't be measured, so the cache had no size limit and no eviction. The helper's `/image` responses also landed in the API cache through `networkFirst`. |
| Memory | Decoded images for three pages; nothing else. |
| Re-reading an old chapter | Page list from the network, then every image from the network: new URLs, nothing matched. |
| Failed or slow image | `applyImage` tried the CDN directly, then the `/image` proxy, then replaced the page with "Page N failed to load" and a manual **Reload** button. Nothing retried by itself. On the desktop, `frontend/image-auto-retry.js` retried main-issued images 3 times (1 s, 3 s, 8 s). |
| Desktop | `/helper-image` is served `Cache-Control: no-store`. Every view went back to the bundled helper. |

## Design

```
reader.js ──► core/reading.js ──► core/reading-pipeline.js ──► core/reading-backend.js
                 (wiring,            chapterPages / page / warm /     browser: core/reading-cache.js
                  maintenance)       preload / cover                     (IndexedDB) + fetch
                                     core/reading-scheduler.js        desktop: the native bridge
                                     (lanes, retry, backoff)             replaces the module → main-
                                                                         process disk cache
```

### Keys

Never a URL. `cacheKeys` in `core/reading-cache.js`:

- `page|source|manga|chapter|index`, a page image
- `list|source|manga|chapter`, a chapter's page list
- `cover|source|manga`, a manga's cover

Each part is URI-encoded, so a `|` inside an id can't forge another key. Manga and chapter are the URLs the source reports, which are stable across sessions, devices and helper restarts. Page headers (`imageHeaders`, the source Referer) travel with the fetch and are not part of the key.

### Storage

- **Browser:** IndexedDB database `nyora-reading-cache`. Its `values` store holds images as `{type, bytes}`, because Safari can't keep a Blob in IndexedDB everywhere, and page lists as `{pages}`. Its `meta` store holds `{key, size, usedAt, preloaded}`, so loading the index never reads an image. Display URLs are object URLs, reference-counted per key and revoked when the last holder releases them.
- **Desktop:** the same contract in the Electron main process: files under `userData/reading-cache`, served through a capability-signed `/reading-cache/` route on the local app server. See the desktop's `electron/reading-cache.cjs`.
- **Downloads:** a different store on both platforms. Nothing here reads, evicts or clears them.

### It looks after itself

There is no setting and no usage readout. The cache's whole policy is `CACHE_POLICY`:

- **Size:** `autoLimitBytes`. 20% of the storage the device offers (`navigator.storage.estimate()`; free disk space on the desktop), at most half of what is actually free, between 128 MB and 2 GB. 512 MB when the device can't say. Recomputed at every maintenance pass.
- **Least recently read first:** checked after every write, evicting down to 90% of the limit.
- **Expiry:** an entry not read for 30 days goes. A preloaded entry nobody opened goes after 3 days. Opening it clears the preloaded mark.
- **Orphans:** pages and covers of a title that is no longer in the library or reading history go. A one-day grace period covers a read in incognito or a history write still pending.
- **Storage pressure:** a quota error on a write drops the oldest quarter of the cache and retries once. If it still fails, the image is held in memory for the visit and reading carries on.
- **When it runs:** `maintain()` runs from `core/reading.js` when the app is idle: 15 s after start-up, after every 100 images written, and after History entries are removed or cleared. It never blocks reading.
- **Persistent storage:** `core/pwa.js` already asks for it, only once there is data worth keeping and never as a first-visit prompt. The cache relies on that and doesn't ask again.
- **Manual control:** none of its own. The existing **Settings → Advanced → Image & API cache → Clear** and **Backup & Data → Erase everything** empty it too.

### Getting a page (`page`)

1. The cache. A hit is a display URL at once, including offline.
2. A miss is queued in the **foreground lane**. The visible page comes first (priority 0), then its neighbours by distance.
3. The fetch: the CDN directly when it allows cross-origin reads, else the helper `/image` proxy with the page's headers. A host that refused once goes straight to the proxy for the rest of the visit. HTML and JSON answers, such as a challenge page, are failures.
4. **Auto reload:** `withRetry` retries after 1 s, 3 s, 8 s and 20 s, each ±20% jitter so a chapter's failures don't retry in lockstep. While the device is offline it waits for the connection instead, and that wait doesn't spend an attempt.
   - When the list came from the cache, the retry uses the revalidated list, because stored URLs may have expired (desktop URLs carry a per-launch capability).
5. While it waits, the slot keeps its reserved size and shows its state: a soft pulse while loading, "Retrying page…", or "Waiting for a connection…".
6. If every retry fails, the browser's own loader (direct, then proxy) gets one more go. Only then does the page show "failed to load". It reloads itself when the connection returns and once more after 30 s, and the Reload button stays.

### Ahead of the reader

- **Rest of the chapter:** on every chapter render, `warm()` queues the remaining pages of the chapter, forward from the current page first, in the foreground lane below the visible pages.
- **Next chapters:** **Settings → Reader → Preload next chapters** offers Off / 1 / 3 / 5 / 10, default 1. The setting is also in the reader's own settings sheet.
  - `preload()` fetches each next chapter's list and then its images in the **background lane**, chapter by chapter in reading order. Reading order is worked out from the chapter numbers, so newest-first sources work too.
  - Background work runs only when no foreground task is waiting, and it has its own smaller budget: 2 of the 4 slots. Preloading never delays the page being read.
  - A queued background fetch is promoted when the reader reaches it, and is never fetched twice.
  - It pauses on Save-Data, 2G-class or cellular connections, where the Network Information API reports them.
  - It is cancelled when the chapter changes (and restarts from the new one) or when the reader leaves the manga. What it already fetched stays cached.
  - The legacy `prefetch` switch still reads: off means 0. A title whose own prefs turned prefetch off preloads none.
- In webtoon mode the existing edge gesture and the end card roll into the next chapter. With its list and images warm, the swap is instant.

### Covers in History and Continue reading

**Root cause.** The cover grid loads each cover with the source's Referer (`source.domain`). History rows loaded theirs with no headers, and the Library "Continue reading" card used a bare `<img>` pointing at the proxy with no headers and no fallback. Many cover CDNs refuse a request without the source site's Referer: the helper's fallback derives a Referer from the image's own host, which is wrong when the CDN is on another domain. Those covers failed and the rows showed their placeholder. Synced entries are worse off: the sync contract stores only the source's name (`source_ref` = `{name}`), so `source.domain` is gone after a pull. Entries whose details had no cover were filled only from the in-memory card cache, which is empty after a reload.

**Fix** (`core/covers.js`, `core/cover-backfill.js`), used by History and the Continue reading card:

1. The cover from the reading cache, keyed `cover|source|manga`. It shows offline and survives a cover URL that has since expired.
2. Otherwise fetched with a Referer derived from what the entry still knows: `source.domain`, else the origin of the manga's `publicUrl` or `url`. Both survive sync, so the contract is unchanged. The fetched cover is cached.
3. Otherwise the browser's loader over each known cover URL.
4. Otherwise, once per title per visit, a lazy lookup: the library's favourite, then the card cache, then the manga's details (two at a time). A new cover is written back to the history entry with `library.patchHistoryCover`, which leaves the entry's order, page and timestamp alone.

## Tests

- `tests/reading-cache.test.mjs`: keys, LRU eviction, refusing oversized entries, reload and clear, offline hit, the automatic size, expiry, preload expiry, orphan removal, quota-error recovery.
- `tests/reading-pipeline.test.mjs`: cache-first reopen offline, key stability across signed URLs, reference-counted object URLs, retry with backoff and states, waiting for a connection, scheduler priority, the background budget, promotion, preloading N chapters, preload marks, cancellation, the constrained-connection pause, joining an in-flight fetch, the preload count, direct versus proxied fetch, cover headers, cover backfill, cover cache keys.
- `tests/reading-cache.browser.mjs` (`npm run test:reading-cache`, after `npm run build`), with fixtures:
  - History and Continue reading covers that need the Referer, or a lookup.
  - The preload setting.
  - Chapter N+1 preloaded and opened with the network blocked.
  - A chapter read before reopened with the network blocked.
