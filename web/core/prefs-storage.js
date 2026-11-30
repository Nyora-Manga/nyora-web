// core/prefs-storage.js — where core/store.js keeps preferences and its cover
// cache. The browser uses localStorage. A host can supply this module instead:
// the desktop commits each preference patch to its native store before the
// change is applied (commitPrefs), and keeps the cover cache in memory only.

const STORAGE_KEY = 'nyora.prefs';
const MANGA_CACHE_KEY = 'nyora.mangacache.v1';

// Defaults a host changes for preferences that were never saved.
export const prefDefaults = {};

/** The saved preferences object, or null. */
export function readPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null; // corrupt storage — fall back to defaults
  }
}

/** Saves the whole, already-merged preferences object. */
export function writePrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage full / disabled — ignore, state still lives in memory */
  }
}

/** Forgets every saved preference (Settings → Advanced → Reset all settings). */
export function resetPrefs() {
  localStorage.removeItem(STORAGE_KEY);
}

// commitPrefs(patch) -> Promise<saved prefs>: set by a host whose store must
// accept a patch before the app shows it. null: writePrefs after merging.
export const commitPrefs = null;

/** The saved cover cache as [url, { coverUrl, … }] pairs. */
export function readMangaCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(MANGA_CACHE_KEY) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return []; // corrupt/absent — ignore
  }
}

// writeMangaCache(entries): null for a host that does not persist the cache.
export function writeMangaCache(entries) {
  try { localStorage.setItem(MANGA_CACHE_KEY, JSON.stringify(entries)); }
  catch { /* quota — ignore */ }
}
