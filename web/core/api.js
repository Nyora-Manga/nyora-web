import { catalogueFetch } from './app-session.js';
// REST client for the data-driven Nyora helper. Public content is read-only;
// personal library and source preferences belong to this browser. Parser failures
// surface to the caller; the browser does not execute source parsers.

import { library } from './library.js';
import * as parserRuntime from './parser-runtime.js';
import downloadManager from './downloads.js';
import { requireSourceId, sourceId } from './source-identity.js';
import * as sourcePreferences from './source-preferences.js';
import { migrateWebSources, sourceMigrationPending } from './source-migration.js';
import { CircuitBreaker, decorrelatedJitter, sleep } from './net.js';
import { CLOUDFLARE_SOURCES } from './cloudflare-sources.js';

// ---- low-level helpers -------------------------------------------------

function parserRoute(path) {
  const route = String(path || '').split('?')[0];
  return route === '/health' ||
    route === '/sources' ||
    route.startsWith('/sources/') ||
    route.startsWith('/manga/') ||
    route === '/search/global' ||
    route === '/suggestions' ||
    route.startsWith('/downloads') ||
    route === '/settings/network';
}

async function parserPost(path, body) {
  if (!parserRoute(path)) return null;
  try {
    return await parserRuntime.handle(path, 'POST', body);
  } catch (e) {
    if (String(e && e.message || '').toLowerCase().includes('not implemented')) return null;
    throw e;
  }
}

async function parserDelete(path) {
  if (!parserRoute(path)) return null;
  try {
    return await parserRuntime.handle(path, 'DELETE');
  } catch (e) {
    if (String(e && e.message || '').toLowerCase().includes('not implemented')) return null;
    throw e;
  }
}

/** Build a "?a=b&c=d" string from a plain object, skipping null/undefined. */
function qs(params) {
  if (!params) return '';
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  }
  return parts.length ? '?' + parts.join('&') : '';
}

/** Parse a Response into JSON (tolerating empty/non-JSON bodies). */
async function parseBody(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    // Non-JSON success (shouldn't happen for these endpoints) — wrap it.
    return { raw: text };
  }
}

/** Throw a useful Error if the response failed or carries an {error}. */
function ensureOk(res, data) {
  if (!res.ok) {
    const msg = (data && data.error) || `The helper returned HTTP ${res.status}`;
    throw new Error(msg);
  }
  if (data && typeof data === 'object' && data.error) {
    throw new Error(data.error);
  }
  return data;
}

// ---- hosted helper (api.hasanraza.tech) --------------------------------
// Absolute base of the hosted parser helper, trailing slash trimmed.
function helperBase() {
  const u = globalThis.NYORA_HELPER_URL || 'https://api.nyora.xyz';
  return String(u).replace(/\/+$/, '');
}

// Client-side load balancing across helper nodes for the JSON API (browse/search/
// details/pages). Configure globalThis.NYORA_HELPER_URLS = ['https://api.nyora.xyz',
// 'https://<owner>-<space>.hf.space', …]; with a single entry this is a no-op and
// behaves exactly like helperBase(). List a node more than once to weight it lower.
//
// IMAGES intentionally stay on helperBase() (the primary VM cluster) — a lean node
// without WARP can't fetch some CDNs, so routing covers through it would break them.
function apiBases() {
  const list = globalThis.NYORA_HELPER_URLS;
  if (Array.isArray(list) && list.length) return list.map((u) => String(u).replace(/\/+$/, ''));
  return [helperBase()];
}

let _apiRR = 0;
// Nodes to try for one request: a rotating primary followed by the rest as failover.
function apiTryOrder() {
  const bases = apiBases();
  if (bases.length < 2) return bases;
  const start = _apiRR++ % bases.length;
  return bases.slice(start).concat(bases.slice(0, start));
}

// Statuses that mean "ask a different node" rather than a real answer: gateway
// errors, a bare 500 (a node mid-restart/crash — e.g. the free HF node
// rebuilding), Cloudflare origin errors 520–524 (524 = origin timeout), and 403.
//
// 403 is here because of what the HF mirror actually does. It is supposed to
// relay CF/IP-banned sources back to api.nyora.xyz; measured, it does not — for
// a Cloudflare-gated source it returns Cloudflare's "Just a moment…" INTERSTITIAL
// HTML, status 403, labelled `content-type: application/json`. parseBody then
// fails on the HTML and the user gets a JSON syntax error instead of the clean
// "source unavailable" the VM produces for the same request. No helper route
// ever answers 403 legitimately, so the honest reading of one is "this node
// could not fetch the source" — go and ask one that might.
const HELPER_FAILOVER_STATUS = new Set([403, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

// The subset that says something about the NODE rather than the SOURCE.
//
// This distinction is load-bearing now that a circuit breaker is watching. A
// Cloudflare-blocked source makes the VM answer 500 (with a structured {error})
// and the HF node answer 403 — on every request, for as long as the user browses
// that source. Counting those as node failures would open the breaker on a
// perfectly healthy primary and drop it out of the rotation, because the user
// looked at a blocked manga. Only transport failures, timeouts and true gateway
// statuses are evidence about a node.
const HELPER_NODE_FAULT_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
// Per-attempt cap so a hung node (accepts the connection but never responds) fails
// over instead of hanging the UI. Generous — legit slow source fetches finish well
// under this, and CF caps its own origin at ~100s anyway.
const HELPER_ATTEMPT_TIMEOUT_MS = 45000;

// fetch a helper route, trying each node in rotation. Falls over to the next node
// on a network error, a per-attempt timeout, or an unhealthy status (see above) —
// a sleeping/overloaded/restarting node transparently defers to a healthy one. Real
// 4xx and parsed {error} pass through. A caller's AbortSignal is honoured, not eaten.
// Rounds of the node list to make. With several nodes configured, one pass is
// already a retry — the next node gets the request. With ONE node (the usual
// deployment) a single pass is a single attempt, and `i < last` is never true,
// so the whole failover block was inert: one transient 502 or dropped
// connection failed the request outright. Sweeping the list more than once,
// with a jittered wait between sweeps, gives the single-node case real retries
// and the multi-node case a second chance after everything looked down.
const HELPER_SWEEPS = 3;
const HELPER_RETRY_BASE_MS = 300;
const HELPER_RETRY_CAP_MS = 4_000;

// A node that is down answers instantly, and re-learning that on every request
// costs the user time it could spend on a healthy node. Opens after four
// consecutive failures, then lets a single probe decide.
const helperBreaker = new CircuitBreaker({ threshold: 4, openMs: 15_000, maxOpenMs: 2 * 60_000 });

async function helperAttempt(base, path, init, outer) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, HELPER_ATTEMPT_TIMEOUT_MS);
  const relay = () => ctrl.abort();
  if (outer) outer.addEventListener('abort', relay, { once: true });
  try {
    const res = String(path).split('?')[0] === '/sources/catalog'
      ? await catalogueFetch(base, helperPath(path), { ...init, signal: ctrl.signal })
      : await fetch(base + helperPath(path), { ...init, signal: ctrl.signal });
    if (HELPER_FAILOVER_STATUS.has(res.status)) {
      const nodeFault = HELPER_NODE_FAULT_STATUS.has(res.status);
      // A source-level failure still proves the node is up and answering.
      if (nodeFault) helperBreaker.fail(base); else helperBreaker.succeed(base);
      const err = new Error('The helper returned HTTP ' + res.status);
      err.helperStatus = res.status;
      err.nodeFault = nodeFault;
      err.response = res;   // kept: if every node says this, it IS the answer
      throw err;
    }
    helperBreaker.succeed(base);
    return res;
  } catch (err) {
    if (outer && outer.aborted) throw err;         // caller cancelled — not the node's fault
    if (err.helperStatus === undefined) helperBreaker.fail(base);
    throw timedOut ? new Error('The helper timed out') : err;
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', relay);
  }
}

async function helperFetch(path, init) {
  const order = apiTryOrder();
  const outer = init && init.signal;
  let lastErr;
  let wait = HELPER_RETRY_BASE_MS;

  for (let sweep = 0; sweep < HELPER_SWEEPS; sweep++) {
    let triedAnyNode = false;
    let sawNodeFault = false;
    let sourceLevel = null;
    for (const base of order) {
      if (outer && outer.aborted) throw outer.reason || new Error('aborted');
      // On the final sweep ignore the breaker: every node being open must not
      // turn into "no request was even attempted".
      if (sweep < HELPER_SWEEPS - 1 && !helperBreaker.allows(base)) continue;
      triedAnyNode = true;
      try {
        return await helperAttempt(base, path, init, outer);
      } catch (err) {
        if (outer && outer.aborted) throw err;
        lastErr = err;
        if (err.helperStatus === undefined || err.nodeFault) sawNodeFault = true;
        // Keep a source-level answer only if it is worth PARSING. The 403 case
        // is Cloudflare's HTML mislabelled as JSON — handing that to the caller
        // would surface a JSON syntax error, which says nothing to anyone.
        else if (err.helperStatus !== 403 && !sourceLevel) sourceLevel = err.response;
      }
    }
    // Every node reachable, every node saying the SOURCE failed. That is not a
    // transient condition to sweep again for — it is the answer. Hand back a
    // real response so the caller surfaces the node's own error message, or
    // stop now with the status rather than making nine pointless calls first.
    if (triedAnyNode && !sawNodeFault) {
      if (sourceLevel) return sourceLevel;
      break;
    }
    if (sweep === HELPER_SWEEPS - 1) break;
    // Every breaker open means the cluster is already known to be down. Waiting
    // does not make that less true — it just makes the user watch a spinner
    // before the same failure. Fall straight through to the final sweep, which
    // dials once regardless, so a known-down cluster fails fast while a
    // transient failure still gets its backoff.
    if (!triedAnyNode) continue;
    // Decorrelated jitter: 133 clients that failed on the same blip must not
    // come back in step and re-create it.
    wait = decorrelatedJitter(HELPER_RETRY_BASE_MS, HELPER_RETRY_CAP_MS, wait);
    await sleep(wait, outer);
  }
  throw lastErr || new Error('No helper could be reached');
}

// Given a proxied "…/image?u=<encoded-cdn-url>" URL, derive a { Referer } of the
// image's own origin. Hotlink/Cloudflare-protected CDNs (e.g. AnisaScans) 403 a
// refererless fetch, which makes the helper's /image return 502 (blank cover).
function refererFromProxied(proxyUrl) {
  try {
    const m = /[?&]u=([^&]+)/.exec(proxyUrl);
    if (!m) return null;
    const origin = new URL(decodeURIComponent(m[1])).origin;
    return { Referer: origin + '/' };
  } catch { return null; }
}

// Map the SPA's internal route names onto the helper's REAL route names. The
// helper serves manga detail/page reads under /manga/details and /manga/pages
// (NOT /sources/details — that prefix-matches the bare /sources context and
// wrongly returns the source list, which broke "open manga").
function helperPath(path) {
  const idx = String(path).indexOf('?');
  const route = idx === -1 ? String(path) : String(path).slice(0, idx);
  const query = idx === -1 ? '' : String(path).slice(idx);
  let r = route;
  if (r === '/sources/details' || r === '/manga/details') r = '/manga/details';
  else if (r === '/sources/pages' || r === '/manga/pages') r = '/manga/pages';
  return r + query;
}

// GET routes served by the hosted helper (the shared, read-only catalog).
function helperGetRoute(path) {
  const route = String(path || '').split('?')[0];
  return route === '/sources/filters' ||
    route === '/sources/catalog' ||
    route === '/sources/popular' ||
    route === '/sources/latest' ||
    route === '/sources/search' ||
    route === '/sources/details' ||
    route === '/sources/pages' ||
    route === '/manga/details' ||
    route === '/manga/pages';
}

async function helperGet(path) {
  const init = { headers: { Accept: 'application/json' } };
  if (String(path).split('?')[0] === '/sources/catalog') init.cache = 'no-store';
  const res = await helperFetch(path, init);
  const data = await parseBody(res);
  return ensureOk(res, data);
}

export async function get(path) {
  // Content (catalog/browse/details/pages) is served ONLY by the hosted helper
  // (api.hasanraza.tech). The old in-browser web-parsers are NOT used as a
  // fallback anymore — that path hit a dead CORS-proxy worker and surfaced the
  // wrong sources. A helper failure surfaces as a clean error to the UI.
  if (helperGetRoute(path)) {
    return await helperGet(path);
  }
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  const data = await parseBody(res);
  return ensureOk(res, data);
}

export async function post(path, body) {
  // Source preferences are per-browser; never mutate the shared helper's state.
  const parserResult = await parserPost(path, body);
  if (parserResult) return parserResult;
  const init = { method: 'POST', headers: { Accept: 'application/json' } };
  if (body !== undefined && body !== null) {
    init.headers['Content-Type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const data = await parseBody(res);
  return ensureOk(res, data);
}

export async function del(path) {
  const parserResult = await parserDelete(path);
  if (parserResult) return parserResult;
  const res = await fetch(path, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  const data = await parseBody(res);
  return ensureOk(res, data);
}


// ---- installed sources (per-browser, shared with cloud sync) -------------
async function currentInstalledIds() {
  return (await fetchCatalog()).filter((e) => sourcePreferences.sourcePreference(e.id).enabled).map((e) => e.id);
}
function pinnedIds() {
  return (_catalogCache || []).filter((e) => sourcePreferences.sourcePreference(e.id).pinned).map((e) => e.id);
}

// The catalog exposes contentType but not always an isNsfw flag; treat adult
// (Hentai) content types as NSFW so the "Show 18+ sources" filter works.
function isNsfwSource(e) {
  return e.isNsfw === true || e.nsfw === true || /hentai|adult|nsfw|18\+/i.test(String(e.contentType || ''));
}

let _catalogCache = null;
let _nsfwIds = null;

// Human source name for an id such as "data:weebcentral" ("Weeb Central"). Falls
// back to the bare slug until the catalogue has loaded in this session.
const SOURCE_NAMES_KEY = 'nyora.sourceNames.v1';
let _sourceNames = null;
function sourceNames() {
  if (_sourceNames) return _sourceNames;
  try { _sourceNames = JSON.parse(localStorage.getItem(SOURCE_NAMES_KEY) || '{}') || {}; } catch { _sourceNames = {}; }
  return _sourceNames;
}
function rememberSourceNames(list) {
  const names = {};
  for (const e of list) if (e && typeof e.id === 'string' && e.name) names[e.id.replace(/^data:/, '').toLowerCase()] = e.name;
  _sourceNames = names;
  try { localStorage.setItem(SOURCE_NAMES_KEY, JSON.stringify(names)); } catch { /* storage unavailable */ }
}
export function sourceDisplayName(raw) {
  const id = typeof raw === 'string' ? raw : (raw && (raw.title || raw.name || raw.id)) || '';
  if (!id) return '';
  const slug = String(id).replace(/^data:/, '');
  return sourceNames()[slug.toLowerCase()] || slug;
}   // Set of source ids flagged adult — for the history guard
async function fetchCatalog() {
  if (_catalogCache) return _catalogCache;
  const res = await get('/sources/catalog?format=data-v1'); // separate from cached legacy snapshots
  const list = (res && (res.entries || res.sources)) || (Array.isArray(res) ? res : null);
  if (!Array.isArray(list) || !list.length || list.some((e) => typeof e?.id !== 'string' || !sourceId(e.id)) || new Set(list.map((e) => e.id)).size !== list.length) {
    throw new Error('The helper has an incompatible catalogue. A data-driven helper update is required.');
  }
  // The helper owns runtime support, broken-source and browser-solver filtering.
  migrateWebSources(library, list);
  // Sources behind Cloudflare need a real browser to pass the challenge, which
  // only the desktop app has. Hide them on web instead of offering sources that
  // fail on every request.
  _catalogCache = list.filter((e) => !e.isBroken && !CLOUDFLARE_SOURCES.has(e.id.toLowerCase()));
  _nsfwIds = new Set(_catalogCache.filter(isNsfwSource).map((e) => e.id));
  rememberSourceNames(list);
  return _catalogCache;
}

// Source IDs are opaque canonical catalogue keys. Never guess a different source.
export async function helperSourceId(raw) {
  return requireSourceId(raw);
}

// ---- the api surface ---------------------------------------------------

export const api = {
  async prepareSourceMigration() {
    if (sourceMigrationPending()) await fetchCatalog();
  },
  // expose the low-level helpers too
  get,
  post,
  del,

  // -- Sources ----------------------------------------------------------
  // The Explore grid: the user's installed sources, resolved from the hosted
  // catalog (NOT the old client-side web-parsers).
  async listSources() {
    const [catalog, ids] = [await fetchCatalog(), await currentInstalledIds()];
    const byId = new Map(catalog.map((e) => [e.id, e]));
    const pinned = new Set(pinnedIds());
    const sources = ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((e) => ({ ...e, isInstalled: true, isNsfw: isNsfwSource(e), isPinned: pinned.has(e.id) }));
    return { sources };
  },
  refreshSources() {
    _catalogCache = null;
    _nsfwIds = null;
    return Promise.resolve({ ok: true });
  },
  /** True/false for known sources, null while metadata is unavailable. */
  isSourceNsfw(id) {
    if (!_catalogCache?.some((e) => e.id === id)) return null;
    return _nsfwIds.has(id);
  },
  // The catalog dialog: the full hosted catalog with isInstalled overlaid from
  // the effective installed set (all by default).
  async catalog() {
    const [catalog, ids] = [await fetchCatalog(), new Set(await currentInstalledIds())];
    return { entries: catalog.map((e) => ({ ...e, isInstalled: ids.has(e.id), isNsfw: isNsfwSource(e) })) };
  },
  async installSource(id) {
    sourcePreferences.setSourcePreference(requireSourceId(id), { enabled: true });
    return { ok: true };
  },
  async uninstallSource(id) {
    sourcePreferences.setSourcePreference(requireSourceId(id), { enabled: false, pinned: false });
    return { ok: true };
  },
  async setInstalledSources(ids, { deferredNsfwIds = [] } = {}) {
    if (!Array.isArray(ids)) throw new Error('Expected a source list.');
    const catalogue = await fetchCatalog();
    const adultIds = new Set(catalogue.filter(isNsfwSource).map((e) => e.id));
    sourcePreferences.setInstalledSources(ids, catalogue, deferredNsfwIds.filter((id) => adultIds.has(id)));
    return { ok: true };
  },
  async enableSetupNsfwSources() {
    const ids = (await fetchCatalog()).filter(isNsfwSource).map((e) => e.id);
    return { added: sourcePreferences.enableSources(ids, true) };
  },
  async installNsfwSources() {
    const ids = (await fetchCatalog()).filter(isNsfwSource).map((e) => e.id);
    return { added: sourcePreferences.enableSources(ids) };
  },
  async pinSource(id, pinned) {
    const canonical = requireSourceId(id);
    sourcePreferences.setSourcePreference(canonical, { pinned: !!pinned, ...(pinned ? { enabled: true } : {}) });
    return { ok: true };
  },
  async sourceFilters(id) {
    return get('/sources/filters' + qs({ id: requireSourceId(id) }));
  },

  // -- Browse -----------------------------------------------------------
  async popular(sid, page = 1) {
    return get('/sources/popular' + qs({ id: await helperSourceId(sid), page }));
  },
  async latest(sid, page = 1) {
    return get('/sources/latest' + qs({ id: await helperSourceId(sid), page }));
  },
  // `filters` (optional) = array of filter objects, sent URL-encoded as `f`.
  async search(sid, q, page = 1, filters) {
    const f = filters && filters.length ? JSON.stringify(filters) : undefined;
    return get('/sources/search' + qs({ id: await helperSourceId(sid), q, page, f }));
  },

  // -- Manga ------------------------------------------------------------
  // Served by the hosted helper as /sources/details and /sources/pages.
  async details(sid, url) {
    const id = await helperSourceId(sid);
    // Direct reader links must know the source rating before writing history.
    const [details] = await Promise.all([
      get('/sources/details' + qs({ id, url })),
      fetchCatalog().catch(() => null),
    ]);
    return details;
  },
  async pages(sid, chapterUrl, refresh) {
    return get('/sources/pages'
      + qs({ id: await helperSourceId(sid), url: chapterUrl, refresh: refresh ? 1 : undefined }));
  },

  // -- Image proxy ------------------------------------------------------
  // Build a hosted-helper proxy URL "<helper>/image?u=<enc>&h=<enc k:v>...".
  // Pass-through unchanged for same-origin ("/...") or inline (data:/blob:) URLs.
  imageUrl(url, headers) {
    if (!url) return '';
    if (url.startsWith('/') || url.startsWith('data:') || url.startsWith('blob:')) return url;
    // The helper emits cover/page URLs already proxied via its OWN loopback host
    // (http://127.0.0.1:8788/image?u=…). Repoint those at the public helper host
    // instead of double-wrapping them (which browsers can't load from localhost).
    const px = url.indexOf('/image?u=');
    if (px !== -1) {
      let repointed = helperBase() + url.slice(px);
      // The loopback proxy URL drops the source Referer that hotlink/Cloudflare-
      // protected CDNs require — without it the helper's fetch 403s and /image
      // returns 502 (blank cover). Re-add it: caller's header, else derive from
      // the image's own origin.
      if (!repointed.includes('&h=')) {
        const hdrs = (headers && typeof headers === 'object' && Object.keys(headers).length)
          ? headers : refererFromProxied(repointed);
        if (hdrs) {
          for (const [k, v] of Object.entries(hdrs)) {
            repointed += `&h=${encodeURIComponent(k + ':' + v)}`;
          }
        }
      }
      return repointed;
    }
    const absUrl = url.startsWith('//') ? 'https:' + url : url;
    let result = `${helperBase()}/image?u=${encodeURIComponent(absUrl)}`;
    if (headers && typeof headers === 'object') {
      for (const [k, v] of Object.entries(headers)) {
        result += `&h=${encodeURIComponent(k + ':' + v)}`;
      }
    }
    return result;
  },

  // -- History (PER-CLIENT via library.js) ------------------------------
  history(limit) {
    return Promise.resolve(library.history(limit));
  },
  recordHistory(body) {
    // body: {manga, sourceId, chapterUrl, chapterId, chapterTitle,
    //        chapterNumber, page, total} — upsert by manga identity.
    return Promise.resolve(library.recordHistory(body));
  },
  removeHistory(body) {
    // {mangaId}
    return Promise.resolve(library.removeHistory(body));
  },
  clearHistory() {
    return Promise.resolve(library.clearHistory());
  },
  clearLibrary() {
    return Promise.resolve(library.clearAll());
  },

  // -- Favourites (PER-CLIENT via library.js) ---------------------------
  favourites() {
    return Promise.resolve(library.favourites());
  },
  toggleFavourite(manga) {
    // Now TAKES THE FULL MANGA OBJECT so the favourites list renders with no
    // fetch. Returns { favourited }.
    return Promise.resolve(library.toggleFavourite(manga));
  },
  checkFavourite(sid, url) {
    // Callers may pass the mangaId via either arg (or a manga object as `sid`).
    const mangaId = url != null ? url : sid;
    return Promise.resolve({ favourited: library.isFavourite(mangaId) });
  },

  // -- Bookmarks (per-page, PER-CLIENT via library.js) ------------------
  bookmarks() {
    return Promise.resolve(library.bookmarks());
  },
  addBookmark(body) {
    // {manga, sourceId, chapterUrl, chapterId, chapterTitle, page, note}.
    return Promise.resolve(library.addBookmark(body));
  },
  removeBookmark(body) {
    // {id} OR {mangaId, chapterId, page}
    return Promise.resolve(library.removeBookmark(body));
  },
  checkBookmark(body) {
    // {mangaId, chapterId, page} -> { bookmarked, id }
    return Promise.resolve(library.checkBookmark(body));
  },

  // -- Updates (client-computed via library.js) -------------------------
  updates() {
    return Promise.resolve(library.updates());
  },
  refreshUpdates() {
    // Genuinely async: library.refreshUpdates() returns a Promise.
    return Promise.resolve(library.refreshUpdates());
  },
  markUpdatesSeen(body) {
    // {mangaId} — blank/missing marks ALL seen.
    return Promise.resolve(library.markUpdatesSeen(body));
  },

  // -- Local CBZ / folder reader ---------------------------------------
  localScan(folder) {
    return get('/local/scan' + qs({ folder }));
  },
  localChapter(path) {
    return get('/local/chapter' + qs({ cbz: path }));
  },
  // Returns a same-origin URL for a page inside a local cbz.
  localImageUrl(path, entry) {
    return '/local/image' + qs({ cbz: path, entry });
  },

  // -- Global search ----------------------------------------------------
  globalSearch(q, limit = 5) {
    return get('/search/global' + qs({ q, limit }));
  },

  // -- Categories (PER-CLIENT via library.js) ---------------------------
  categories() {
    return Promise.resolve(library.categories());
  },
  // favourites within a category (response shape — {entries}).
  categoryManga(categoryId) {
    return Promise.resolve(library.categoryManga(categoryId));
  },
  createCategory(title) {
    return Promise.resolve(library.createCategory(title));
  },
  renameCategory(id, title) {
    return Promise.resolve(library.renameCategory(id, title));
  },
  deleteCategory(id) {
    return Promise.resolve(library.deleteCategory(id));
  },
  addToCategory(body) {
    // {mangaId, categoryId}
    return Promise.resolve(library.addToCategory(body));
  },
  removeFromCategory(body) {
    // {mangaId, categoryId}
    return Promise.resolve(library.removeFromCategory(body));
  },
  categoriesForManga(sid, url) {
    // Callers may pass the mangaId via either arg (or a manga object as `sid`).
    const mangaId = url != null ? url : sid;
    return Promise.resolve(library.categoriesForManga(mangaId));
  },

  // -- Per-manga reader prefs (PER-CLIENT via library.js) ---------------
  mangaPrefs(sid, url) {
    const mangaId = url != null ? url : sid;
    return Promise.resolve(library.mangaPrefs(mangaId));
  },
  saveMangaPrefs(body) {
    // {mangaId, readerMode, brightness, contrast, saturation, hue, palette}
    return Promise.resolve(library.saveMangaPrefs(body));
  },
  clearMangaPrefs(body) {
    // {mangaId}
    return Promise.resolve(library.clearMangaPrefs(body));
  },

  // -- Downloads (PER-CLIENT via downloads.js) --------------------------
  // The browser has no JVM download service, so downloads run client-side:
  // pages are fetched through the image proxy and packed into CBZ/ZIP archives
  // kept in IndexedDB. These wrappers keep old call-sites working; richer ops
  // (range enqueue, retry, save-to-device, live events) use the manager direct.
  downloads() {
    return Promise.resolve({ entries: downloadManager.list() });
  },
  startDownload(body) {
    // {sourceId, mangaUrl, chapterUrl, mangaTitle, chapterTitle, chapterId,
    //  chapterNumber, mangaId} — single chapter.
    return Promise.resolve(downloadManager.enqueue([{
      sourceId: body && body.sourceId,
      mangaId: body && body.mangaId,
      mangaUrl: body && body.mangaUrl,
      mangaTitle: body && body.mangaTitle,
      chapterUrl: body && body.chapterUrl,
      chapterId: body && body.chapterId,
      chapterTitle: body && body.chapterTitle,
      chapterNumber: body && body.chapterNumber,
    }]));
  },
  cancelDownload(id) {
    return Promise.resolve(downloadManager.cancel(id));
  },
  downloadSettings() {
    const s = downloadManager.getSettings();
    // maxConcurrentDownloads alias kept for any legacy reader of this shape.
    return Promise.resolve({ settings: { ...s, maxConcurrentDownloads: s.maxConcurrent } });
  },
  saveDownloadSettings(body) {
    const patch = {};
    if (body) {
      if (body.maxConcurrent !== undefined) patch.maxConcurrent = body.maxConcurrent;
      else if (body.maxConcurrentDownloads !== undefined) patch.maxConcurrent = body.maxConcurrentDownloads;
      if (body.imageConcurrency !== undefined) patch.imageConcurrency = body.imageConcurrency;
      if (body.retries !== undefined) patch.retries = body.retries;
      if (body.format !== undefined) patch.format = body.format;
      if (body.keepOffline !== undefined) patch.keepOffline = body.keepOffline;
      if (body.saveToDevice !== undefined) patch.saveToDevice = body.saveToDevice;
    }
    const s = downloadManager.saveSettings(patch);
    return Promise.resolve({ settings: { ...s, maxConcurrentDownloads: s.maxConcurrent } });
  },

  // -- Network settings -------------------------------------------------
  networkSettings() {
    return get('/settings/network');
  },
  saveNetworkSettings(body) {
    // {proxyType, proxyAddress, proxyPort, dnsOverHttps, githubMirror,
    //  imagesProxy, sslBypass, disableConnectivityCheck} — all optional.
    return post('/settings/network' + qs(body));
  },

  // -- Stats (client-computed via library.js) ---------------------------
  stats() {
    return Promise.resolve(library.stats());
  },

  // -- Suggestions ------------------------------------------------------
  suggestions() {
    return get('/suggestions');
  },

  // -- Alternative sources for a title ---------------------------------
  // Server param is `title`. Signature kept flexible: alternatives(sid, url, title)
  // or alternatives(title). The last non-null string is treated as the title.
  alternatives(sid, url, title) {
    const t = title != null ? title : (url != null ? url : sid);
    return get('/manga/alternatives' + qs({ title: t }));
  },

  // -- Backup (PER-CLIENT via library.js) -------------------------------
  // Export the whole library object (the export shape).
  exportBackup() {
    return Promise.resolve(library.exportData());
  },
  // Import accepts the export object, or a raw JSON string of it.
  importBackup(json) {
    const obj = typeof json === 'string'
      ? (() => { try { return JSON.parse(json); } catch { return null; } })()
      : json;
    return Promise.resolve(library.importData(obj));
  },

  // (Account sync is handled entirely by core/sync.js against the hosted
  //  stream backend at NYORA_SYNC_URL.)
};

export default api;
