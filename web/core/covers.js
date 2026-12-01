// core/covers.js — covers for rows that only remember a manga (History, Continue reading).
//
// The cover grid loads each cover with its source's Referer, because many cover CDNs refuse a
// request without one. History rows used to load theirs bare, and a synced entry has lost the
// source's domain altogether (the sync contract keeps only the source's name), so those covers
// failed and the row fell back to its placeholder. Here a cover:
//   1. comes from the reading cache, keyed by source + manga rather than its URL, so it shows
//      offline and survives a cover URL that has since expired;
//   2. otherwise is fetched with a Referer derived from what the entry still knows — the
//      source's domain, else the manga's own page — and kept in that cache;
//   3. otherwise falls back to the browser's loader over every known cover URL;
//   4. and when there is no working URL at all, is looked up again, once per visit, from the
//      library, the card cache or the manga's details, and written back to the history entry.

import { applyImage } from './ui.js';
import { api } from './api.js';
import { store } from './store.js';
import library from './library.js';
import { readingPipeline } from './reading.js';
import { isAbort } from './reading-scheduler.js';
import { coverHeaders, coverCandidates, createCoverBackfill } from './cover-backfill.js';

export { coverHeaders };

let sharedBackfill = null;
const backfill = (manga, sourceId) => (sharedBackfill ||= createCoverBackfill({
  favourites: () => library.favourites().entries || [],
  cachedManga: (url) => store.cachedManga(url),
  details: (sid, url) => api.details(sid, url),
  persist: (manga, sid, fields) => library.patchHistoryCover?.(manga, sid, fields),
}))(manga, sourceId);

// ---- loading ----------------------------------------------------------------

// Show `manga`'s cover in `img`. Each attempt gets a fresh <img> (an image's error listeners
// from one attempt must not fire for the next), so `onFail(node)` gets the node now in the
// document, for the caller to replace with its placeholder.
export function loadCover(img, manga, { sourceId, onFail, retry = true } = {}) {
  const headers = coverHeaders(manga);
  const candidates = coverCandidates(manga);
  let current = img, attempts = 0;
  const fresh = () => {
    if (attempts++ === 0) return current;
    const next = current.cloneNode(false);
    next.removeAttribute('src');
    if (current.parentNode) current.replaceWith(next);
    current = next;
    return next;
  };
  const fail = () => onFail?.(current);

  const giveUp = () => {
    if (!retry) { fail(); return; }
    backfill(manga, sourceId).then((found) => {
      if (found && current.isConnected !== false) loadCover(fresh(), { ...manga, ...found }, { sourceId, onFail, retry: false });
      else fail();
    }, fail);
  };
  const browserChain = (i = 0) => {
    if (i >= candidates.length) { giveUp(); return; }
    applyImage(fresh(), candidates[i], headers, () => browserChain(i + 1));
  };

  let pipeline = null;
  try { pipeline = sourceId && manga && manga.url ? readingPipeline() : null; } catch { pipeline = null; }
  if (!pipeline) { browserChain(); return; }
  pipeline.cover(sourceId, manga, { headers }).then((hit) => {
    if (!hit) { browserChain(); return; }
    const node = fresh();
    node.addEventListener('load', () => setTimeout(() => pipeline.release(hit.key), 5000), { once: true });
    node.addEventListener('error', () => { pipeline.release(hit.key); browserChain(); }, { once: true });
    node.src = hit.url;
  }, (error) => { if (!isAbort(error)) browserChain(); });
}
