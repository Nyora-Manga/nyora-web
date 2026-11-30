// core/store.js — observable prefs (localStorage-backed) + a hash router.
//
//  store  : appearance / reader prefs persisted to 'nyora.prefs',
//           deep-merged via set(), with subscribe() + applyTheme(); plus
//           store.source — the current Source object shared across screens.
//  router : hash router. navigate(name, params) -> '#/name?k=v'; onChange(cb);
//           current() -> {name, params}; back(); start(routesMap, defaultName).

import { prefDefaults, readPrefs, writePrefs, commitPrefs, readMangaCache, writeMangaCache } from './prefs-storage.js';
import { resolveInterfaceLayout } from './interface-layout.js';

// Nyora has one look, the MacLean editorial design with its rose accent, in a
// dark and a light variant (styles.css). These keys came from older builds'
// colour-scheme, custom-accent and dark-style options and are dropped on load.
const RETIRED_PREFS = ['accent', 'colorScheme', 'darkStyle'];

const DEFAULT_PREFS = {
  interfaceLayout: 'AUTO', // 'AUTO' | 'STANDARD' | 'IOS_GLASS'
  appearance: 'DARK', // 'DARK' | 'LIGHT' | 'SYSTEM'
  gridSize: 'M',        // cover grid density: 'S' | 'M' | 'L'
  showCardTitles: true, // titles under covers in grids
  reduceMotion: false,  // dampen page/app animations
  uiScale: 'M',         // interface scale: 'S' | 'M' | 'L'
  navRail: false,       // desktop sidebar as an icon-only rail
  noBlur: false,        // disable backdrop blur (low-power devices)
  showNsfw: false,
  noNsfwHistory: false, // when true, 18+ manga are never written to history
  incognito: false,     // when true, NO reading history is recorded
  searchScope: 'pinned', // universal search: 'pinned' sources only | 'all' installed
  // Master gate for the beta on-device AI features (translation + colorization).
  // Off by default: the reader hides the translate/colorize toggles and never
  // auto-applies them until this is enabled in Settings → Experimental.
  experimental: false,
  // Optional LLM refinement for the in-image translator (mirrors Android's
  // AI Translate settings). Key stays in this browser's localStorage only.
  // Empty endpoint/model fall back to the provider's default at call time.
  aiProvider: 'openai', // 'openai' | 'anthropic' (compatible APIs)
  aiEndpoint: '',
  aiApiKey: '',
  aiModel: '',
  aiFandom: false,      // fetch series/fandom context (AniList) before refining
  reader: {
    mode: 'WEBTOON', // 'WEBTOON' | 'PAGED' | 'PAGED_RTL'
    fit: 'WIDTH', // 'WIDTH' | 'HEIGHT'
    prefetch: true,
    webtoonWidth: 70,
    colorize: false,    // AI manga colorization (client-side model)
    translate: false,   // in-image AI translation (client-side models)
    translateTo: 'en',
    translateFrom: 'auto', // OCR language: auto (from source) | ja | zh | ko | en
    keepAwake: true,     // hold a screen wake lock while reading
    tapZones: true,      // paged modes: tap left/right edges to turn pages
    edgeGestures: true,  // webtoon: wheel/swipe past a boundary rolls chapters
  },
};

// ---- deep helpers ------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Recursively clone so callers can't mutate our internal state by reference. */
function deepClone(v) {
  if (Array.isArray(v)) return v.map(deepClone);
  if (isPlainObject(v)) {
    const out = {};
    for (const k of Object.keys(v)) out[k] = deepClone(v[k]);
    return out;
  }
  return v;
}

/** Deep-merge `patch` into `target` in place. Arrays/scalars overwrite. */
function deepMerge(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    // JSON.parse produces a real own '__proto__' key, so a crafted prefs blob
    // could otherwise walk into Object.prototype and pollute it app-wide.
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isPlainObject(v) && isPlainObject(target[k])) {
      deepMerge(target[k], v);
    } else {
      target[k] = deepClone(v);
    }
  }
  return target;
}

deepMerge(DEFAULT_PREFS, prefDefaults);

function withoutRetired(prefs) {
  for (const key of RETIRED_PREFS) delete prefs[key];
  return prefs;
}

function loadPrefs() {
  const base = deepClone(DEFAULT_PREFS);
  const saved = readPrefs();
  if (saved) deepMerge(base, saved);
  return withoutRetired(base);
}

// ---- the store ---------------------------------------------------------

function createStore() {
  let prefs = loadPrefs();
  const subscribers = new Set();
  // Display-field cache (cover/title) keyed by manga url. Populated by the
  // card() grid helper so a details view reached by navigation can still show
  // the cover when a source's /manga/details omits it (e.g. AsuraScans returns
  // an empty coverUrl — the cover only ever comes from the list entry).
  const mangaCache = new Map();
  // Persist the cover cache so covers survive reloads and flow into details,
  // favourites and the library (the source `details` endpoint often omits them).
  const MANGA_CACHE_MAX = 500;
  for (const [url, v] of readMangaCache()) if (url && v) mangaCache.set(url, v);
  let _mcTimer = null;
  function persistMangaCache() {
    if (_mcTimer || !writeMangaCache) return;
    _mcTimer = setTimeout(() => {
      _mcTimer = null;
      writeMangaCache([...mangaCache.entries()].slice(-MANGA_CACHE_MAX));
    }, 800);
  }

  function notify() {
    const snapshot = deepClone(prefs);
    for (const cb of subscribers) {
      try {
        cb(snapshot);
      } catch (e) {
        /* ignore subscriber error */
      }
    }
  }

  const store = {
    // current Source object shared across screens (not persisted).
    source: null,

    /** Returns a deep clone of the current prefs (safe to read freely). */
    get() {
      return deepClone(prefs);
    },

    /** Deep-merge a patch, persist, apply theme, and notify subscribers. Where
     *  the host commits preferences itself, returns a promise and applies the
     *  saved preferences once they are committed. */
    set(patch) {
      if (!patch || typeof patch !== 'object') return store.get();
      patch = withoutRetired({ ...patch }); // e.g. a settings backup from an older build
      if (commitPrefs) {
        return commitPrefs(patch).then((committed) => {
          prefs = withoutRetired(deepMerge(deepClone(DEFAULT_PREFS), committed));
          applyTheme();
          notify();
          return store.get();
        });
      }
      deepMerge(prefs, patch);
      writePrefs(prefs);
      applyTheme();
      notify();
      return store.get();
    },

    /** Subscribe to changes. Returns an unsubscribe fn. */
    subscribe(cb) {
      if (typeof cb !== 'function') return () => {};
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },

    /** Remember a manga's display fields (cover/title) keyed by its url. */
    cacheManga(m) {
      if (m && m.url) {
        const v = {
          coverUrl: m.coverUrl || '',
          largeCoverUrl: m.largeCoverUrl || '',
          title: m.title || '',
          isNsfw: m.isNsfw === true,
        };
        mangaCache.delete(m.url);       // move-to-end (recency for the LRU cap)
        mangaCache.set(m.url, v);
        if (mangaCache.size > MANGA_CACHE_MAX) mangaCache.delete(mangaCache.keys().next().value);
        if (v.coverUrl || v.largeCoverUrl) persistMangaCache();
      }
    },

    /** Recall cached display fields for a manga url (or null). */
    cachedManga(url) {
      return (url && mangaCache.get(url)) || null;
    },
  };

  /** Stamp data-theme (DARK | LIGHT) on root/body; styles.css holds both palettes. */
  function applyTheme() {
    const root = document.documentElement;
    root.dataset.uiLayout = resolveInterfaceLayout(prefs.interfaceLayout);
    // SYSTEM follows the OS; a change listener below re-applies live.
    const theme = prefs.appearance === 'SYSTEM'
      ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'LIGHT' : 'DARK')
      : (prefs.appearance === 'LIGHT' ? 'LIGHT' : 'DARK');
    root.setAttribute('data-theme', theme);
    if (document.body) document.body.setAttribute('data-theme', theme);
    // Cover-grid density + card title visibility + reduced motion.
    const GRID = { S: '124px', M: '158px', L: '196px' };
    root.style.setProperty('--card-min', GRID[prefs.gridSize] || GRID.M);
    // Interface scale via zoom (layout-aware, unlike transform).
    root.style.zoom = ({ S: '0.92', L: '1.08' })[prefs.uiScale] || '';
    if (document.body) {
      document.body.classList.toggle('hide-card-titles', prefs.showCardTitles === false);
      document.body.classList.toggle('reduce-motion', prefs.reduceMotion === true);
      document.body.classList.toggle('nav-rail', prefs.navRail === true);
      document.body.classList.toggle('no-blur', prefs.noBlur === true);
    }
    // theme-color for mobile browser chrome / PWA. <meta> can't use var(), so
    // resolve the concrete value of the --bg token instead of hardcoding a literal.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
      if (bg) meta.setAttribute('content', bg);
    }
  }

  store.applyTheme = applyTheme;
  // Follow OS theme changes live while in SYSTEM mode.
  if (typeof window !== 'undefined' && window.matchMedia) {
    try {
      window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
        if (prefs.appearance === 'SYSTEM') applyTheme();
      });
    } catch { /* older browsers */ }
  }
  return store;
}

export const store = createStore();
export const applyTheme = () => store.applyTheme();

// ---- hash router -------------------------------------------------------

/** Encode a params object into a query string (no leading '?'). */
function encodeParams(params) {
  if (!params) return '';
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  }
  return parts.join('&');
}

/** Decode a query string (no leading '?') into a plain string-valued object. */
function decodeParams(query) {
  const out = {};
  if (!query) return out;
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const idx = pair.indexOf('=');
    if (idx < 0) {
      out[decodeURIComponent(pair)] = '';
    } else {
      const k = decodeURIComponent(pair.slice(0, idx));
      const v = decodeURIComponent(pair.slice(idx + 1));
      out[k] = v;
    }
  }
  return out;
}

/** Parse a raw hash ('#/name?k=v') into {name, params}. */
function parseHash(hash, defaultName) {
  let h = (hash || '').replace(/^#/, '');
  if (h.startsWith('/')) h = h.slice(1);
  if (!h) return { name: defaultName, params: {} };
  const qIdx = h.indexOf('?');
  const name = qIdx < 0 ? h : h.slice(0, qIdx);
  const query = qIdx < 0 ? '' : h.slice(qIdx + 1);
  return { name: name || defaultName, params: decodeParams(query) };
}

function createRouter() {
  const listeners = new Set();
  let routes = {};
  let defaultName = 'explore';
  let started = false;

  function current() {
    return parseHash(location.hash, defaultName);
  }

  function emit() {
    const route = current();
    for (const cb of listeners) {
      try {
        cb(route);
      } catch (e) {
        /* ignore listener error */
      }
    }
  }

  function navigate(name, params) {
    const query = encodeParams(params);
    const target = '#/' + name + (query ? '?' + query : '');
    if (location.hash === target) {
      // Same hash — fire manually so re-navigation still re-renders.
      emit();
    } else {
      location.hash = target;
    }
  }

  function onChange(cb) {
    if (typeof cb !== 'function') return () => {};
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  function back() {
    history.back();
  }

  function start(routesMap, fallbackName) {
    routes = routesMap || {};
    if (fallbackName) defaultName = fallbackName;
    if (!started) {
      window.addEventListener('hashchange', emit);
      started = true;
    }
    if (!location.hash || location.hash === '#' || location.hash === '#/') {
      navigate(defaultName);
    } else {
      emit();
    }
  }

  return {
    routes: () => routes,
    current,
    navigate,
    onChange,
    back,
    start,
  };
}

export const router = createRouter();

export default { store, router, applyTheme };
