// Responsive layout audit: every main screen at phone, tablet and desktop sizes, plus a short
// window and a narrow desktop-host window. Run after npm run build.
//
//   npm run test:responsive
//   RESPONSIVE_ONLY=reader,filters RESPONSIVE_VIEWPORTS=320x568,1280x600 npm run test:responsive
//   RESPONSIVE_SHOTS=1 npm run test:responsive    # screenshot passing scenarios too
//
// Each scenario is checked for: horizontal or vertical page scroll, elements spilling past the viewport,
// vertical scrollers that also scroll sideways (a classic Windows scrollbar appears there), text that
// overlaps other text, text cut by a clipping ancestor, content starting under the sticky topbar or tab
// bar, the sidebar wordmark scrolled away, more than one scroll surface in the reader,
// clipped or colliding controls, text cut off without an ellipsis or title, undersized targets
// (30px tall with a pointer, 44px on touch phones, as in the desktop smoke-layout and iOS tests),
// dialogs that do not fit or scroll, the sidebar/tab bar switch at 761px, cover grids and the
// reader chrome. A failing scenario is screenshotted with its offenders outlined.
import { createServer } from 'node:http';
import { readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { markChangelogSeen } from './app-version.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const project = resolve(import.meta.dirname, '..');
const evidence = resolve(project, process.env.RESPONSIVE_EVIDENCE || 'test-results/responsive');
await rm(evidence, { recursive: true, force: true });
await mkdir(evidence, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
// The desktop host keeps its shell and the wide Settings at every width (responsiveShell false,
// readingRoom true). Its window is audited with the unbundled modules and those two flags flipped.
const desktopPlatform = source => source
  .replace('responsiveShell: true', 'responsiveShell: false')
  .replace('readingRoom: false', 'readingRoom: true')
  .replace('welcome: true', 'welcome: false')
  .replace('changelog: true', 'changelog: false')
  .replace('async boot() {}', "async boot() { document.documentElement.dataset.nyoraPlatform = 'desktop'; }");
async function serve(root, rewrite = {}) {
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://localhost').pathname;
      const path = resolve(root, '.' + (name === '/' ? '/index.html' : name));
      if (!path.startsWith(root + sep)) throw Error('Path');
      let bytes = await readFile(path);
      if (rewrite[name]) bytes = rewrite[name](bytes.toString('utf8'));
      res.setHeader('content-type', types[extname(path)] || 'application/octet-stream');
      res.end(bytes);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

// ---- fixtures (the same data the desktop and mobile suites use) -------------------------------
const sources = Array.from({ length: 60 }, (_, i) => ({ id: 'data:fixture' + i, name: 'Fixture ' + String(i).padStart(2, '0') + (i === 3 ? ' source with a long descriptive name' : ''), lang: i % 3 === 0 ? 'ja' : 'en', isInstalled: true, isNsfw: i === 59 }));
const chapters = Array.from({ length: 30 }, (_, i) => ({ id: 'chapter-' + i, url: 'https://example.org/chapter/' + i, title: 'Chapter ' + i + (i === 2 ? ': a chapter title long enough to need wrapping or an ellipsis' : ''), number: i, scanlator: i % 4 ? '' : 'Fixture Scans' }));
const catalogue = JSON.parse(await readFile(resolve(project, 'data/series.json'), 'utf8')).series.slice(0, 12);
const manga = { id: 'fixture-manga', title: 'Fixture manga with a fairly long title', url: 'https://example.org/manga', author: 'Fixture Author', description: catalogue[0].description, tags: ['Action', 'Drama', 'Fantasy', 'Romance', 'Supernatural'], state: 'ONGOING', coverUrl: '/icon.png', source: { name: sources[0].id }, chapters };
const books = catalogue.map((entry, i) => ({ ...manga, id: 'book-' + i, title: entry.title, coverUrl: '/icon.png', url: 'https://example.org/manga/' + i }));
const feedItems = catalogue.map(entry => ({ id: entry.id, title: { english: entry.title, romaji: entry.title }, coverImage: { large: '/icon.png' }, description: entry.description, genres: entry.genres, averageScore: 85, format: 'MANGA', countryOfOrigin: 'JP', status: entry.status }));
const filters = { filters: [{ name: 'Status', values: ['ONGOING', 'FINISHED', 'HIATUS', 'ABANDONED'] }, { name: 'Sort', values: ['POPULARITY', 'UPDATED', 'NEWEST', 'ALPHABETICAL'] }], tags: ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery', 'Romance', 'Sci-fi', 'Slice of life', 'Sports', 'Supernatural'].map(title => ({ key: title.toLowerCase(), title })), tagsExclusion: true, searchWithFilters: true };
const library = {
  favourites: Object.fromEntries(books.map((m, i) => [m.id, { manga: m, addedAt: i + 1 }])),
  history: Object.fromEntries(books.slice(0, 6).map((m, i) => [m.id, { manga: m, mangaId: m.id, sourceId: m.source.name, chapterUrl: chapters[i].url, chapterTitle: chapters[i].title, page: 2, total: 10, updatedAt: Date.now() - i * 86400000 }])),
};
const icon = await readFile(resolve(project, 'web/icon.png'));
const readerRoute = 'reader?sid=data%3Afixture0&url=https%3A%2F%2Fexample.org%2Fmanga&chapterUrl=https%3A%2F%2Fexample.org%2Fchapter%2F1';
const detailsRoute = 'details?sid=data%3Afixture0&url=https%3A%2F%2Fexample.org%2Fmanga';
const browseRoute = 'explore?source=data%3Afixture3';
const settingsSections = ['appearance', 'reader', 'downloads', 'content', 'sync', 'tracking', 'backup', 'advanced', 'experimental', 'about'];

// ---- viewports --------------------------------------------------------------------------------
const heights = { 320: 568, 360: 640, 390: 844, 414: 896, 600: 960, 760: 1024, 761: 1024, 768: 1024, 900: 900, 1024: 768, 1280: 800, 1440: 900, 1920: 1080 };
let viewports = [
  ...Object.entries(heights).map(([w, h]) => ({ width: +w, height: h })),
  { width: 1280, height: 600 },
  // Browser windows under Windows display scaling: 1366x768 at 125% and 150%, 1536x864 at 125%.
  { width: 1093, height: 580 },
  { width: 911, height: 450 },
  { width: 1229, height: 620 },
  { width: 700, height: 1000, host: 'desktop' },
  { width: 860, height: 600, host: 'desktop' },
].map(v => ({ ...v, label: `${v.width}x${v.height}${v.host ? '-' + v.host : ''}`, touch: !v.host && v.width <= 760 }));
if (process.env.RESPONSIVE_VIEWPORTS) {
  const want = process.env.RESPONSIVE_VIEWPORTS.split(',');
  viewports = viewports.filter(v => want.some(w => v.label === w || String(v.width) === w));
}

// ---- scenarios --------------------------------------------------------------------------------
// profile: which stored data the context starts with. desktopOnly: needs the desktop shell.
// Windows display scaling: RESPONSIVE_SCALE=1.25 renders every viewport at that device pixel ratio.
const scale = Number(process.env.RESPONSIVE_SCALE || 1);
const scenarios = [
  { name: 'library-empty', profile: 'empty', route: 'library' },
  { name: 'library', profile: 'populated', route: 'library', wait: '.card' },
  { name: 'discover', profile: 'empty', route: 'discover', wait: '.discover-hero-title' },
  { name: 'sources', profile: 'empty', route: 'explore', wait: '.source-tile' },
  { name: 'browse', profile: 'empty', route: browseRoute, wait: '.card' },
  { name: 'search', profile: 'populated', route: 'search?q=Fixture', wait: '.search-results .card' },
  { name: 'details', profile: 'populated', route: detailsRoute, wait: '.d2-ch' },
  { name: 'reader-paged', profile: 'paged', route: readerRoute, wait: 'img.reader-page', reader: true },
  { name: 'reader-vertical', profile: 'populated', route: readerRoute, wait: 'img.reader-page', reader: true },
  { name: 'updates', profile: 'populated', route: 'updates' },
  { name: 'history', profile: 'populated', route: 'history' },
  { name: 'downloads', profile: 'empty', route: 'downloads' },
  { name: 'settings', profile: 'empty', route: 'settings' },
  // A settings page scrolled to its end shows its last row whole: no panel or window edge cuts it.
  ...settingsSections.map(s => ({ name: 'settings-' + s, profile: 'empty', route: 'settings?s=' + s, end: '.settings-section > :last-child' })),
  { name: 'filters', profile: 'empty', route: browseRoute, wait: '.card', dialog: true, async open(page) {
    await page.getByRole('button', { name: /^Filter & sort/ }).first().click();
    await page.getByRole('dialog').waitFor();
  } },
  { name: 'palette', profile: 'empty', route: 'library', desktopOnly: true, dialog: true, async open(page) {
    await page.getByRole('button', { name: 'Search manga or actions' }).click();
    await page.locator('.desktop-command-input').waitFor();
  } },
  { name: 'local', profile: 'empty', route: 'local' },
  // The desktop host has no welcome screen (platform welcome: false).
  { name: 'welcome', profile: 'fresh', route: 'library', wait: '.wlc-ghost', webOnly: true },
  // A desktop host shows a source notice above the view; the reader still owns the whole pane
  // and turning pages scrolls nothing behind it.
  { name: 'reader-notice', profile: 'paged', route: readerRoute, wait: 'img.reader-page', reader: true, async open(page) {
    await page.evaluate(() => {
      const notice = Object.assign(document.createElement('section'), { id: 'desktop-source-status', textContent: 'Fixture source needs a check.' });
      document.getElementById('view').before(notice);
    });
    await page.keyboard.press('ArrowRight');
    // Let the smooth page turn settle on its slide.
    await page.waitForFunction(() => { const t = document.querySelector('.reader-paged-track'); const s = t && t.children[1]; return s && Math.abs(s.getBoundingClientRect().left - t.getBoundingClientRect().left) < 1; });
  } },
  { name: 'reader-sheet', profile: 'paged', route: readerRoute, wait: 'img.reader-page', reader: true, dialog: true, async open(page) {
    await page.locator('.reader-bar.top').getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('dialog').waitFor();
  } },
];
if (process.env.RESPONSIVE_ONLY) {
  const want = process.env.RESPONSIVE_ONLY.split(',');
  scenarios.splice(0, scenarios.length, ...scenarios.filter(s => want.some(w => s.name === w || s.name.startsWith(w + '-'))));
}

const profiles = {
  empty: { prefs: {} },
  populated: { prefs: {}, library },
  paged: { prefs: { reader: { mode: 'PAGED' } }, library },
  fresh: { prefs: {}, fresh: true },
};

// Scrolls every scroller holding the last matching element to its end, then measures how much of
// that element still sits under a panel edge, the window edge or the phone tab bar.
function lastEnd(selector) {
  const last = [...document.querySelectorAll(selector)].filter(el => el.checkVisibility() && el.getBoundingClientRect().height > 0).pop();
  if (!last) return null;
  for (let a = last.parentElement; a; a = a.parentElement) if (/auto|scroll/.test(getComputedStyle(a).overflowY)) a.scrollTop = a.scrollHeight;
  let bottom = innerHeight;
  const tabbar = document.getElementById('tabbar');
  if (tabbar && tabbar.checkVisibility()) bottom = Math.min(bottom, tabbar.getBoundingClientRect().top);
  for (let a = last.parentElement; a && a !== document.documentElement; a = a.parentElement) {
    const s = getComputedStyle(a);
    if (/auto|scroll|hidden|clip/.test(s.overflowY)) bottom = Math.min(bottom, a.getBoundingClientRect().bottom - parseFloat(s.borderBottomWidth));
  }
  const cut = last.getBoundingClientRect().bottom - bottom;
  return cut > 1 ? { cut: Math.round(cut), el: last.tagName.toLowerCase() + '.' + [...last.classList].join('.') } : null;
}

// ---- the in-page audit ------------------------------------------------------------------------
function inspect({ touch, desktop, reader }) {
  const vw = document.documentElement.clientWidth, vh = innerHeight;
  const issues = [];
  const marked = new Set();
  const label = el => {
    const text = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const cls = [...el.classList].slice(0, 2).map(c => '.' + c).join('');
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}${text ? ` "${text}"` : ''}`;
  };
  const add = (kind, el, detail) => { issues.push({ kind, el: label(el), detail }); if (marked.size < 40) { marked.add(el); el.setAttribute('data-audit-fail', kind); } };
  const shown = el => {
    if (el.closest('[inert],[aria-hidden="true"],[hidden]')) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const style = el => getComputedStyle(el);
  const clips = s => /hidden|clip/.test(s.overflowX) || /hidden|clip/.test(s.overflowY);
  const scrolls = s => /auto|scroll/.test(s.overflowX) || /auto|scroll/.test(s.overflowY);
  const layer = el => { for (let p = el; p && p !== document.body; p = p.parentElement) { const pos = style(p).position; if (pos === 'fixed' || pos === 'sticky') return p; } return null; };
  // A modal confines the audit to itself: the page behind it is inert to the user.
  const modal = [...document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open]')].filter(shown).at(-1);
  const scope = modal || document.body;
  const all = [...scope.querySelectorAll('*')].filter(el => !el.closest('svg') && shown(el));

  // 1. The page itself never scrolls sideways.
  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 1) issues.push({ kind: 'page-scroll', el: 'html', detail: `scrollWidth ${sw} > ${vw}` });

  // 2. Nothing spills past the viewport unless a scroller or clipper inside it contains it.
  const contained = el => {
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const s = style(p);
      if (s.overflowX !== 'visible') { const r = p.getBoundingClientRect(); if (r.left >= -1 && r.right <= vw + 1) return true; }
      if (s.position === 'fixed') break;
    }
    return false;
  };
  const spill = new Set();
  for (const el of all) {
    const r = el.getBoundingClientRect();
    const partly = (r.right > vw + 1 && r.left < vw - 1) || (r.left < -1 && r.right > 1);
    if (!partly || contained(el)) continue;
    if (el.parentElement && spill.has(el.parentElement)) { spill.add(el); continue; }
    spill.add(el);
    add('viewport-overflow', el, `x ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`);
  }

  // 3. Interactive controls: sized for the pointer, not clipped, not covered, not colliding.
  const controls = all.filter(el => el.matches('a[href],button,select,textarea,summary,input:not([type=hidden]),[role=button],[role=tab],[role=menuitem],[role=switch],[role=option],[role=checkbox],[role=radio]'))
    .filter(el => !el.parentElement.closest('a[href],button,[role=button],[role=tab],[role=menuitem],[role=option]'));
  const inlineText = el => el.tagName === 'A' && style(el).display === 'inline' && [...el.parentElement.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const min = touch ? 44 : 30;
  for (const el of controls) {
    let box = el;
    if (el.matches('input[type=checkbox],input[type=radio]')) box = el.closest('label') || el;
    if (el.matches('input[type=range],input[type=color]') || inlineText(el)) box = null;
    // A control whose visible box is drawn by a pseudo-element or a sized child still counts
    // only what can be hit: the element's own border box.
    if (box) {
      const r = box.getBoundingClientRect();
      const short = r.height < min - 0.5, narrow = touch && r.width < min - 0.5;
      if (short || narrow) add('target-size', el, `${Math.round(r.width)}x${Math.round(r.height)} < ${min}`);
    }
    const r = el.getBoundingClientRect();
    // Clipped by a non-scrolling ancestor.
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = style(p);
      if (s.position === 'fixed' || scrolls(s)) break;
      if (!clips(s)) continue;
      const pr = p.getBoundingClientRect();
      const cut = Math.max(pr.left - r.left, r.right - pr.right, pr.top - r.top, r.bottom - pr.bottom);
      if (cut > 2) { add('clipped', el, `cut ${Math.round(cut)}px by ${label(p)}`); break; }
    }
    // Covered at its centre by something it does not contain (content scrolling under fixed or
    // sticky chrome is expected).
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx > 0 && cx < vw && cy > 0 && cy < vh) {
      let visibleInScrollers = true;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (!scrolls(style(p)) && !clips(style(p))) continue;
        const pr = p.getBoundingClientRect();
        if (cx < pr.left || cx > pr.right || cy < pr.top || cy > pr.bottom) { visibleInScrollers = false; break; }
      }
      const hit = visibleInScrollers && document.elementFromPoint(cx, cy);
      if (hit && !el.contains(hit) && !hit.contains(el) && !(el.htmlFor && hit.closest('label'))) {
        const hitLayer = layer(hit);
        if (!(hitLayer && hitLayer !== layer(el) && !hitLayer.contains(el)) && !hit.closest('.toast, #toasts'))
          add('covered', el, `by ${label(hit)}`);
      }
    }
  }
  // Flow-laid-out controls never collide (overlaid card buttons are positioned on purpose).
  // Each is measured where it can be seen: inside its scrollers and clippers.
  const seen = el => {
    const r = el.getBoundingClientRect(), v = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = style(p);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const pr = p.getBoundingClientRect();
      v.left = Math.max(v.left, pr.left); v.top = Math.max(v.top, pr.top); v.right = Math.min(v.right, pr.right); v.bottom = Math.min(v.bottom, pr.bottom);
      if (s.position === 'fixed') break;
    }
    return v;
  };
  const flow = controls.filter(el => !/absolute|fixed/.test(style(el).position));
  const layers = new Map(flow.map(el => [el, layer(el)]));
  const boxes = new Map(flow.map(el => [el, seen(el)]));
  for (let i = 0; i < flow.length; i++) for (let j = i + 1; j < flow.length; j++) {
    if (layers.get(flow[i]) !== layers.get(flow[j])) continue;
    const a = boxes.get(flow[i]), b = boxes.get(flow[j]);
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 2 && h > 2 && !flow[i].contains(flow[j]) && !flow[j].contains(flow[i])) add('overlap', flow[i], `with ${label(flow[j])} (${Math.round(w)}x${Math.round(h)})`);
  }

  // 4. Text is never cut off silently: an ellipsis, a line clamp or a title must say so.
  for (const el of all) {
    if (el.matches('input,textarea,select,img,video,canvas,svg,[contenteditable]') || el.closest('[title]')) continue;
    if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    if (el.clientWidth <= 2 || el.clientHeight <= 2) continue; // screen-reader-only text
    const s = style(el);
    if (s.webkitLineClamp !== 'none' && s.webkitLineClamp) continue;
    const cutX = el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(s.overflowX) && s.textOverflow !== 'ellipsis';
    const cutY = el.scrollHeight > el.clientHeight + 2 && /hidden|clip/.test(s.overflowY) && s.textOverflow !== 'ellipsis';
    if (cutX || cutY) add('truncated', el, cutX ? `text ${el.scrollWidth} > ${el.clientWidth}` : `text ${el.scrollHeight} > ${el.clientHeight} tall`);
  }

  // 4b. Text never overlaps other text, and no clipping ancestor cuts it. Measured on the text
  // itself (a Range), so padding and empty boxes do not count.
  const textRect = el => {
    const range = document.createRange();
    let box = null;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        box = box ? { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) } : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }
    }
    return box;
  };
  const texts = all.filter(el => !el.matches('input,textarea,select,option,script,style,[contenteditable]') && el.clientWidth > 2 && el.clientHeight > 2)
    .map(el => ({ el, box: textRect(el) })).filter(t => t.box && t.box.bottom > 0 && t.box.top < vh && t.box.right > 0 && t.box.left < vw);
  const clipBox = el => {
    // The visible part of an element: inside every clipping or scrolling ancestor up to a fixed layer.
    const v = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const s = style(p);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const pr = p.getBoundingClientRect();
        v.left = Math.max(v.left, pr.left); v.top = Math.max(v.top, pr.top); v.right = Math.min(v.right, pr.right); v.bottom = Math.min(v.bottom, pr.bottom);
      }
      if (s.position === 'fixed') break;
    }
    return v;
  };
  for (const t of texts) {
    const s = style(t.el);
    if (s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none') || t.el.closest('[title]')) continue;
    // Cut by a clipping (not scrolling) ancestor: text that can never be scrolled into view.
    for (let p = t.el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = style(p);
      if (scrolls(ps) || ps.position === 'fixed') break;
      if (!clips(ps) || ps.textOverflow === 'ellipsis' || (ps.webkitLineClamp && ps.webkitLineClamp !== 'none')) continue;
      const pr = p.getBoundingClientRect();
      const cut = Math.max(pr.left - t.box.left, t.box.right - pr.right, pr.top - t.box.top, t.box.bottom - pr.bottom);
      if (cut > 2 && !(t.box.right < pr.left || t.box.left > pr.right || t.box.bottom < pr.top || t.box.top > pr.bottom)) { add('text-clipped', t.el, `cut ${Math.round(cut)}px by ${label(p)}`); break; }
    }
  }
  const ownClip = el => { const s = style(el); if (!clips(s) && !scrolls(s)) return null; const r = el.getBoundingClientRect(); return r; };
  const visibleTexts = texts.map(t => { const c = clipBox(t.el), o = ownClip(t.el); if (o) { c.left = Math.max(c.left, o.left); c.top = Math.max(c.top, o.top); c.right = Math.min(c.right, o.right); c.bottom = Math.min(c.bottom, o.bottom); } return { ...t, vis: { left: Math.max(t.box.left, c.left), top: Math.max(t.box.top, c.top), right: Math.min(t.box.right, c.right), bottom: Math.min(t.box.bottom, c.bottom) } }; })
    .filter(t => t.vis.right - t.vis.left > 1 && t.vis.bottom - t.vis.top > 1);
  const textLayers = new Map(visibleTexts.map(t => [t.el, layer(t.el)]));
  for (let i = 0; i < visibleTexts.length; i++) for (let j = i + 1; j < visibleTexts.length; j++) {
    const a = visibleTexts[i], b = visibleTexts[j];
    if (a.el.contains(b.el) || b.el.contains(a.el) || textLayers.get(a.el) !== textLayers.get(b.el)) continue;
    const w = Math.min(a.vis.right, b.vis.right) - Math.max(a.vis.left, b.vis.left), h = Math.min(a.vis.bottom, b.vis.bottom) - Math.max(a.vis.top, b.vis.top);
    if (w > 2 && h > 2) add('text-overlap', a.el, `with ${label(b.el)} (${Math.round(w)}x${Math.round(h)})`);
  }

  // A control's label stays inside the control (a label that spills out of its button reads as
  // overlapping the next control, and one that is clipped reads as truncated).
  for (const c of controls.filter(el => el.matches('button,a,[role=button],[role=tab],summary'))) {
    const cr = c.getBoundingClientRect();
    for (const t of texts.filter(t => c.contains(t.el))) {
      const s = style(t.el);
      if (s.textOverflow === 'ellipsis' || (s.webkitLineClamp && s.webkitLineClamp !== 'none')) continue;
      const out = Math.max(cr.left - t.box.left, t.box.right - cr.right);
      if (out > 2) { add('label-overflow', c, `label ${Math.round(out)}px outside`); break; }
    }
  }

  // 4c. Nothing in the page starts under the sticky topbar or the tab bar (the view is at its top).
  // Content below the fold may pass under a bottom bar while it scrolls, so the tab bar is checked
  // with the view scrolled to its end, and the topbar with the view at its start.
  const view = document.getElementById('view');
  const underChrome = (chrome) => {
    const cr = chrome.getBoundingClientRect();
    for (const el of [...view.querySelectorAll('*')].filter(shown)) {
      if (chrome.contains(el) || layer(el) || el.children.length && !el.matches('button,a,input')) continue;
      const box = textRect(el) || (el.matches('button,a,input,img') ? el.getBoundingClientRect() : null);
      if (!box) continue;
      const c = clipBox(el);
      const w = Math.min(box.right, cr.right, c.right) - Math.max(box.left, cr.left, c.left), h = Math.min(box.bottom, cr.bottom, c.bottom) - Math.max(box.top, cr.top, c.top);
      if (w > 2 && h > 2) add('under-chrome', el, `under ${label(chrome)}`);
    }
  };
  if (view && !modal && shown(view)) {
    const start = view.scrollTop;
    const topbar = document.getElementById('topbar'), tabbar = document.getElementById('tabbar');
    view.scrollTop = 0;
    if (topbar && shown(topbar) && /sticky|fixed|absolute/.test(style(topbar).position) && topbar.getBoundingClientRect().bottom > view.getBoundingClientRect().top + 1) underChrome(topbar);
    view.scrollTop = view.scrollHeight;
    if (tabbar && shown(tabbar) && /fixed|sticky/.test(style(tabbar).position)) underChrome(tabbar);
    view.scrollTop = start;
  }

  // 4d. Scroll surfaces. The document never scrolls (the shell is a fixed frame), a vertical scroller
  // never scrolls sideways (overlay scrollbars hide that on macOS; Windows draws a classic bar), the
  // wordmark stays in view, and the reader is the only thing that scrolls while reading.
  const root = document.documentElement;
  if (root.scrollHeight > root.clientHeight + 1) issues.push({ kind: 'page-scroll', el: 'html', detail: `scrollHeight ${root.scrollHeight} > ${root.clientHeight}` });
  if (scrollY || root.scrollTop) issues.push({ kind: 'page-scroll', el: 'html', detail: `scrolled to ${scrollY}` });
  for (const el of [...document.querySelectorAll('body *')].filter(shown)) {
    const s = style(el);
    if (!/auto|scroll/.test(s.overflowY) || !/auto|scroll/.test(s.overflowX)) continue;
    if (el.scrollWidth > el.clientWidth + 1 && el.clientHeight > 40) add('scroll-x', el, `scrollWidth ${el.scrollWidth} > ${el.clientWidth}`);
  }
  const brand = document.querySelector('#sidebar .brand');
  if (brand && shown(brand)) {
    const br = brand.getBoundingClientRect(), sr = document.getElementById('sidebar').getBoundingClientRect();
    if (br.top < sr.top - 1 || br.top < -1) add('brand-hidden', brand, `top ${Math.round(br.top)}`);
  }
  if (reader && !modal) {
    const surfaces = [...document.querySelectorAll('body *')].filter(shown).filter(el => {
      const s = style(el);
      if (!/auto|scroll/.test(s.overflowY) || el.scrollHeight <= el.clientHeight + 1 || s.scrollbarWidth === 'none') return false;
      const c = clipBox(el), r = el.getBoundingClientRect();
      return Math.min(r.right, c.right, vw) - Math.max(r.left, c.left, 0) > 4 && Math.min(r.bottom, c.bottom, vh) - Math.max(r.top, c.top, 0) > 4;
    });
    if (surfaces.length > 1) add('scroll-surfaces', surfaces[0], `${surfaces.length} scroll surfaces: ${surfaces.map(label).join(', ')}`);
    if (view && (view.scrollTop || view.scrollHeight > view.clientHeight + 1)) add('scroll-surfaces', view, `#view behind the reader scrolls (${view.scrollTop}/${view.scrollHeight - view.clientHeight})`);
    const rv = document.querySelector('.reader-view');
    if (rv) { const r = rv.getBoundingClientRect(); if (r.top < -1 || r.bottom > vh + 1) add('reader-fit', rv, `reader ${Math.round(r.top)}..${Math.round(r.bottom)} in ${vh}`); }
  }

  // 5. Dialogs fit the viewport and scroll inside.
  for (const d of [...document.querySelectorAll('[role="dialog"], dialog[open], [role="menu"]')].filter(shown)) {
    const r = d.getBoundingClientRect();
    if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) add('dialog-fit', d, `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} in ${vw}x${vh}`);
    const overflowing = [...d.querySelectorAll('*')].filter(shown).some(c => c.getBoundingClientRect().bottom > r.bottom + 2 && ![...d.querySelectorAll('*'), d].some(s => s.contains(c) && s !== c && scrolls(style(s)) && s.scrollHeight > s.clientHeight));
    if (overflowing) add('dialog-scroll', d, 'content below the dialog with no scroller');
  }

  // 6. Navigation: sidebar/rail on desktop, tab bar on phones, never both.
  const tabbar = document.getElementById('tabbar'), sidebar = document.getElementById('sidebar');
  const inView = el => { if (!el || !shown(el)) return false; const r = el.getBoundingClientRect(); return r.right > 1 && r.left < vw - 1 && r.bottom > 1 && r.top < vh - 1; };
  const nav = { tabbar: inView(tabbar), sidebar: inView(sidebar), desktopNav: !!document.querySelector('.desktop-main-nav'), platform: document.documentElement.dataset.nyoraPlatform, route: document.body.dataset.route };

  // 7. Cover grids reflow: equal tracks, no overflow, no column-sized hole in a full row.
  for (const g of all.filter(el => el.matches('.grid'))) {
    const items = [...g.children].filter(shown);
    if (items.length < 2) continue;
    const gr = g.getBoundingClientRect(), s = style(g);
    const inner = { left: gr.left + parseFloat(s.paddingLeft), right: gr.right - parseFloat(s.paddingRight) };
    const rects = items.map(i => i.getBoundingClientRect());
    const widths = rects.map(r => r.width);
    if (Math.max(...widths) - Math.min(...widths) > 1.5) add('grid', g, `uneven tracks ${Math.round(Math.min(...widths))}-${Math.round(Math.max(...widths))}`);
    if (rects.some(r => r.right > inner.right + 1 || r.left < inner.left - 1)) add('grid', g, 'items outside the grid');
    const top = rects[0].top, row = rects.filter(r => Math.abs(r.top - top) < 1);
    if (items.length > row.length) {
      const hole = inner.right - row.at(-1).right;
      if (hole > widths[0] * 0.6) add('grid', g, `${Math.round(hole)}px empty at the end of a full row`);
    }
    if (widths[0] > Math.max(260, vw * 0.6) && rects.length > 1) add('grid', g, `cover tracks ${Math.round(widths[0])}px wide`);
  }

  // 8. Reader chrome: bars on screen, controls inside them.
  let readerState = null;
  if (reader) {
    const bars = [...document.querySelectorAll('.reader-bar')].filter(shown);
    readerState = { bars: bars.length };
    for (const b of bars) {
      const r = b.getBoundingClientRect();
      if (r.top < -1 || r.bottom > vh + 1 || r.left < -1 || r.right > vw + 1) add('reader-chrome', b, `bar ${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)}`);
      if (b.scrollWidth > b.clientWidth + 1 && !scrolls(style(b))) add('reader-chrome', b, `content ${b.scrollWidth} > ${b.clientWidth}`);
    }
  }
  return { issues, nav, readerState, desktop };
}

// ---- runner -----------------------------------------------------------------------------------
const webHost = await serve(resolve(project, 'dist'));
const desktopHost = await serve(resolve(project, 'web'), { '/core/platform.js': desktopPlatform });
const browser = await chromium.launch({ headless: true, channel: process.env.CHROMIUM_CHANNEL || 'chrome' });
const results = [];
const errors = [];

async function routeFixtures(page) {
  await page.route('https://**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/app/session') return route.fulfill({ json: { token: 'test-ticket', expiresIn: 300 } });
    if (url.pathname.includes('/sources/catalog')) return route.fulfill({ json: { entries: sources } });
    if (url.pathname.includes('/sources/filters')) return route.fulfill({ json: filters });
    if (url.pathname.includes('/manga/pages')) return route.fulfill({ json: { pages: Array.from({ length: 6 }, () => ({ url: '/icon.png' })) } });
    if (url.pathname.includes('/manga/details')) return route.fulfill({ json: { manga, chapters } });
    if (/\/sources\/(popular|latest|search)/.test(url.pathname)) return route.fulfill({ json: { entries: books, hasNextPage: false } });
    if (url.pathname === '/image') return route.fulfill({ contentType: 'image/png', body: icon });
    return route.abort();
  });
}

// Routes change by hash, so a dialog would outlive its scenario.
async function closeDialogs(page) {
  for (let i = 0; i < 3 && await page.locator('[role="dialog"]').count(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); }
}

async function run(viewport, profileName, list) {
  const profile = profiles[profileName];
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: scale, hasTouch: viewport.touch, isMobile: false, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.addInitScript(({ prefs, library, feedItems, fresh }) => {
    if (sessionStorage.getItem('audit-init')) return;
    sessionStorage.setItem('audit-init', '1');
    localStorage.clear();
    if (!fresh) localStorage.setItem('nyora.web.onboarded.v1', '1');
    localStorage.setItem('nyora.prefs', JSON.stringify({ reduceMotion: true, ...prefs }));
    if (library) localStorage.setItem('nyora.library.v1', JSON.stringify(library));
    localStorage.setItem('nyora.discover.feed.v2', JSON.stringify({ at: Date.now(), feed: { trending: feedItems, manhwa: feedItems, manga: feedItems, manhua: [], action: [], romance: [], fantasy: [] } }));
  }, { prefs: profile.prefs, library: profile.library, feedItems, fresh: !!profile.fresh });
  await markChangelogSeen(context);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(`${viewport.label}: ${e.message}`));
  await routeFixtures(page);
  const base = viewport.host === 'desktop' ? desktopHost.url : webHost.url;
  for (const scenario of list) {
    const id = `${scenario.name}@${viewport.label}`;
    try {
      await page.goto(base + '/#/' + scenario.route);
      await page.locator('#splash').waitFor({ state: 'detached' });
      if (!profile.fresh) await page.waitForFunction(name => document.body.dataset.route === name, scenario.route.split('?')[0]);
      if (scenario.wait) await page.locator(scenario.wait).first().waitFor();
      if (scenario.reader) await page.locator('.reader-bar').first().waitFor();
      if (scenario.open) await scenario.open(page);
      await page.evaluate(() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))));
      await page.waitForTimeout(scenario.dialog ? 250 : 120);
      const desktop = await page.evaluate(() => document.documentElement.dataset.nyoraPlatform === 'desktop');
      const report = await page.evaluate(inspect, { touch: viewport.touch, desktop, reader: !!scenario.reader });
      const { nav } = report;
      // Navigation switches cleanly at 761px; the desktop host keeps its shell everywhere.
      const wide = viewport.host === 'desktop' || viewport.width >= 761;
      if (!scenario.reader && scenario.route.split('?')[0] !== 'details' || wide) {
        if (scenario.reader) { /* the reader hides the tab bar and topbar on phones */ }
        else if (wide) {
          if (nav.tabbar) report.issues.push({ kind: 'nav', el: '#tabbar', detail: 'tab bar visible beside the desktop shell' });
          if (!nav.desktopNav || nav.platform !== 'desktop') report.issues.push({ kind: 'nav', el: '#sidebar', detail: `desktop shell missing (${nav.platform})` });
        } else {
          if (!nav.tabbar) report.issues.push({ kind: 'nav', el: '#tabbar', detail: 'tab bar hidden on a phone' });
          if (nav.sidebar) report.issues.push({ kind: 'nav', el: '#sidebar', detail: 'drawer open on a phone' });
          if (nav.desktopNav) report.issues.push({ kind: 'nav', el: '.desktop-main-nav', detail: 'desktop nav on a phone' });
        }
      }
      if (scenario.reader && !scenario.dialog && !report.readerState?.bars) report.issues.push({ kind: 'reader-chrome', el: '.reader-bar', detail: 'no reader bars shown' });
      if (scenario.end) {
        const cut = await page.evaluate(lastEnd, scenario.end);
        if (cut) report.issues.push({ kind: 'end-unreachable', el: cut.el, detail: `last row cut ${cut.cut}px after scrolling to the end` });
      }
      let shot = null;
      if (report.issues.length || process.env.RESPONSIVE_SHOTS) {
        shot = resolve(evidence, `${scenario.name}-${viewport.label}.png`);
        await page.addStyleTag({ content: '[data-audit-fail]{outline:2px solid #f0f !important;outline-offset:-1px !important}' });
        await page.screenshot({ path: shot });
      }
      results.push({ id, scenario: scenario.name, viewport: viewport.label, issues: report.issues, shot });
      if (scenario.dialog) await closeDialogs(page);
    } catch (error) {
      const shot = resolve(evidence, `${scenario.name}-${viewport.label}-error.png`);
      await page.screenshot({ path: shot }).catch(() => {});
      results.push({ id, scenario: scenario.name, viewport: viewport.label, issues: [{ kind: 'error', el: '', detail: error.message.split('\n')[0] }], shot });
      await closeDialogs(page);
    }
  }
  await context.close();
}

try {
  const jobs = [];
  for (const viewport of viewports) for (const profileName of Object.keys(profiles)) {
    const list = scenarios.filter(s => s.profile === profileName && (!s.desktopOnly || viewport.host === 'desktop' || viewport.width >= 761) && !(s.webOnly && viewport.host));
    if (list.length) jobs.push(() => run(viewport, profileName, list));
  }
  const workers = Number(process.env.RESPONSIVE_WORKERS || 4);
  await Promise.all(Array.from({ length: workers }, async () => { while (jobs.length) await jobs.shift()(); }));
} finally {
  await browser.close();
  await new Promise(r => webHost.server.close(r));
  await new Promise(r => desktopHost.server.close(r));
}

results.sort((a, b) => a.id.localeCompare(b.id));
await writeFile(resolve(evidence, 'report.json'), JSON.stringify({ results, errors }, null, 2));
const failing = results.filter(r => r.issues.length);
for (const r of failing) {
  console.log(`FAIL ${r.id}`);
  for (const i of r.issues.slice(0, 12)) console.log(`  ${i.kind}: ${i.el} ${i.detail}`);
  if (r.issues.length > 12) console.log(`  … ${r.issues.length - 12} more`);
}
for (const e of errors) console.log('PAGE ERROR ' + e);
console.log(`${results.length - failing.length}/${results.length} scenarios pass across ${viewports.length} viewports. Report: ${resolve(evidence, 'report.json')}`);
if (failing.length || errors.length) process.exit(1);
