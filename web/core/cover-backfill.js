// core/cover-backfill.js — what a cover's Referer should be, and finding a cover again when the
// one a history entry stored is missing or broken. Pure: core/covers.js supplies the library,
// card cache and details it reads from.

const absolute = (value) => { try { const url = new URL(value); return /^https?:$/.test(url.protocol) ? url : null; } catch { return null; } };

// The Referer a source's CDN expects, from whatever the entry still has.
export function coverHeaders(manga) {
  if (!manga) return undefined;
  const domain = manga.source && typeof manga.source === 'object' && manga.source.domain;
  if (domain) return { Referer: `https://${String(domain).replace(/^https?:\/\//, '').replace(/\/.*$/, '')}/` };
  const page = absolute(manga.publicUrl) || absolute(manga.url);
  return page ? { Referer: `${page.origin}/` } : undefined;
}

export const coverCandidates = (manga) => [...new Set([manga?.coverUrl, manga?.largeCoverUrl].filter(Boolean))];

// ---- backfill ---------------------------------------------------------------

// Look a cover up again, from cheapest to dearest. `deps` exists for tests.
// favourites() -> library entries, cachedManga(url) -> the card cache's manga, details(sid, url)
// -> the source's details, persist(manga, sid, fields) writes the cover back to history.
export function createCoverBackfill({
  favourites = () => [], cachedManga = () => null, details = async () => null, persist = () => {},
  concurrency = 2,
} = {}) {
  const attempted = new Map(); // "source|url" -> Promise<fields | null>
  let running = 0;
  const waiting = [];
  const slot = () => (running < concurrency ? Promise.resolve(running++) : new Promise((resolve) => waiting.push(resolve)).then(() => running++));
  const done = () => { running--; waiting.shift()?.(); };

  async function lookup(manga, sourceId, known) {
    const fresh = (m) => {
      const cover = m && (m.coverUrl || m.largeCoverUrl);
      return cover && !known.has(cover) ? { coverUrl: m.coverUrl || cover, largeCoverUrl: m.largeCoverUrl || cover } : null;
    };
    const fav = favourites().find((entry) => {
      const m = entry && (entry.manga || entry);
      return m && ((manga.id != null && String(m.id) === String(manga.id)) || (manga.url && m.url === manga.url));
    });
    let found = fresh(fav && (fav.manga || fav)) || fresh(manga.url && cachedManga(manga.url));
    if (!found && sourceId && manga.url) {
      await slot();
      try { found = fresh((await details(sourceId, manga.url))?.manga); }
      catch { found = null; }
      finally { done(); }
    }
    if (found) { try { await persist(manga, sourceId, found); } catch { /* shown, if not saved */ } }
    return found;
  }

  // A replacement cover for `manga`, or null. Asked at most once per title per visit.
  return function backfill(manga, sourceId) {
    if (!manga || !manga.url) return Promise.resolve(null);
    const id = `${sourceId || ''}|${manga.url}`;
    if (!attempted.has(id)) attempted.set(id, lookup(manga, sourceId, new Set(coverCandidates(manga))));
    return attempted.get(id);
  };
}

