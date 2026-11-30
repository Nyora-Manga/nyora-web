// screens/settings.js — client-side preferences for the Nyora web SPA.

import { api } from '../core/api.js';
import { colorizeModelReady, downloadColorizeModel } from '../core/colorize/engine.js';
import {
  el, toast, btn, sectionHeader, confirmDialog, icon, iconBtn, menuSelect, m3Range, schemeCard, segmented,
} from '../core/ui.js';
import {
  store, router, COLOR_SCHEMES, resolveAccent, detectBrowserAccent,
} from '../core/store.js';
import library from '../core/library.js';
import { platform } from '../core/platform.js';
import sync from '../core/sync.js';
import { showPreferences } from './preferences.js';
import { field, settingRow, switchToggle } from './settings-ui.js';
import { sections } from './settings-sections.js';
import { TL_LANGS, TL_SOURCES } from '../core/translate/mt.js';

export const meta = {
  title: 'Settings',
  nav: true,
  icon: 'settings',
  order: 90,
};

// Colour-scheme preview cards are shared with onboarding — see schemeCard in
// core/ui.js.

// Android-style preference screens: the settings route is a hub listing the
// categories; tapping one navigates to '#/settings?s=<id>', a sub-page with a
// back header and only that category's preferences.
const SECTIONS = [
  { id: 'appearance', name: 'Appearance', sub: 'Theme and color scheme', icon: 'palette', build: buildAppearance },
  { id: 'reader', name: 'Reader', sub: 'Default reading mode, fit and prefetch', icon: 'book', build: buildReader },
  { id: 'downloads', name: 'Downloads', icon: 'download', ...sections.downloads },
  { id: 'content', name: 'Content', sub: 'Adult sources, incognito and search scope', icon: 'eye', build: buildContent },
  { id: 'sync', name: 'Cloud Sync', icon: 'refresh', ...sections.sync },
  { id: 'tracking', name: 'Tracking', icon: 'bookmark', ...sections.tracking },
  { id: 'backup', name: 'Backup & Data', icon: 'download', ...sections.backup },
  { id: 'advanced', name: 'Advanced', icon: 'bars', ...sections.advanced },
  { id: 'experimental', name: 'Experimental', sub: 'On-device AI translation & colorization (beta)', icon: 'flask', build: buildExperimental },
  { id: 'about', name: 'About', icon: 'info', ...sections.about },
];

// A settings-hub row (icon + name + sub + chevron) that drills into a sub-page.
// Reused by the top-level hub AND by nested hubs (Experimental → Translation…).
function navRow(name, sub, iconName, onClick, disabled) {
  const row = el('div', {
    class: 'settings-nav-row' + (disabled ? ' is-disabled' : ''),
    role: 'button', tabindex: disabled ? '-1' : '0',
    'aria-disabled': disabled ? 'true' : null,
  },
    el('span', { class: 'settings-nav-icon' }, icon(iconName)),
    el('div', { class: 'row-main' },
      el('div', { class: 'name' }, name),
      el('div', { class: 'sub' }, sub),
    ),
    el('span', { class: 'settings-nav-chevron' }, icon('chevron')),
  );
  if (!disabled) {
    row.addEventListener('click', onClick);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } });
  }
  return row;
}

// Nested sub-pages of Experimental (recursive settings). Function refs are
// hoisted, so this literal can reference the builders defined further down.
const EXP_CHILDREN = {
  translation: { name: 'Translation', sub: 'Translate speech bubbles on the page', icon: 'globe', build: buildExpTranslation },
  colorization: { name: 'Colorization', sub: 'Colour black-and-white pages on this device', icon: 'droplet', build: buildExpColorization },
};

// Wide windows get the categories beside the open section; phones drill into one category at a
// time. A host can ask for the wide layout at every width.
const wideLayout = () => platform.readingRoom || matchMedia('(min-width:761px)').matches;

export function render(view, params) {
  if (wideLayout()) { renderReadingRoom(view, params); return; }
  view.replaceChildren();
  const s = params && params.s;
  const sub = params && params.sub;

  // Top-level hub.
  if (!s) {
    view.append(sectionHeader('Settings'));
    const list = el('div', { class: 'settings-nav' });
    for (const sec of SECTIONS) {
      list.appendChild(navRow(sec.name, sec.sub, sec.icon, () => router.navigate('settings', { s: sec.id })));
    }
    view.append(list);
    return;
  }

  const section = SECTIONS.find((x) => x.id === s);
  if (!section) { router.navigate('settings'); return; }

  // Recursive sub-page: Experimental → Translation / Colorization.
  if (s === 'experimental' && sub && EXP_CHILDREN[sub]) {
    const child = EXP_CHILDREN[sub];
    const back = iconBtn('back', () => router.navigate('settings', { s: 'experimental' }), 'Back to Experimental');
    view.append(el('div', { class: 'settings-subheader' }, back, el('h1', null, child.name)));
    if (store.get().experimental !== true) {
      view.append(el('p', { class: 'exp-hint' }, 'Enable experimental features to use this.'));
    }
    view.append(child.build());
    return;
  }

  const back = iconBtn('back', () => router.navigate('settings'), 'Back to settings');
  view.append(el('div', { class: 'settings-subheader' }, back, el('h1', null, section.name)));
  view.append(section.build());
}

// Reading Room: categories beside the open section (Appearance by default), always visible.
function renderReadingRoom(view, params) {
  view.replaceChildren();
  const s = params && params.s;
  const sub = params && params.sub;
  const section = SECTIONS.find((item) => item.id === (s || 'appearance'));
  if (!section) { router.navigate('settings'); return; }
  view.append(sectionHeader('Settings'));
  const list = el('nav', { class: 'settings-nav reading-settings-categories', 'aria-label': 'Settings categories' });
  for (const item of SECTIONS) {
    const row = navRow(item.name, item.sub, item.icon, () => router.navigate('settings', { s: item.id }));
    if (item.id === section.id) { row.classList.add('is-current'); row.setAttribute('aria-current', 'page'); }
    list.append(row);
  }
  const detail = el('div', { class: 'reading-settings-detail' });
  const layout = el('div', { class: 'reading-settings-layout' + (s ? ' has-selection' : ' is-hub') }, list, detail);
  view.append(layout);
  if (s === 'experimental' && sub && EXP_CHILDREN[sub]) {
    const child = EXP_CHILDREN[sub];
    const back = iconBtn('back', () => router.navigate('settings', { s: 'experimental' }), 'Back to Experimental');
    detail.append(el('div', { class: 'settings-subheader reading-settings-nested' }, back, el('h1', null, child.name)));
    if (store.get().experimental !== true) detail.append(el('p', { class: 'exp-hint' }, 'Enable experimental features to use this.'));
    detail.append(child.build());
    return;
  }
  const back = iconBtn('back', () => router.navigate('settings'), 'Back to settings');
  detail.append(el('div', { class: 'settings-subheader' }, back, el('h1', null, section.name)), section.build());
}

function buildAppearance() {
  const prefs = store.get();
  const section = el('section', { class: 'settings-section' });
  section.append(settingRow('Layout', '',
    segmented([{ value: 'AUTO', label: 'Automatic' }, { value: 'STANDARD', label: 'Standard' }, { value: 'IOS_GLASS', label: 'Glass' }],
      ['AUTO', 'STANDARD', 'IOS_GLASS'].includes(prefs.interfaceLayout) ? prefs.interfaceLayout : 'AUTO',
      async (value) => await platform.mutate(() => store.set({ interfaceLayout: value })))));
  // The preview shows the reader's own Continue-reading entry in the chosen
  // theme, the same card the Library opens with.
  if (wideLayout()) {
    const last = (library.history(1).entries || [])[0];
    const lastTitle = last && ((last.manga && last.manga.title) || last.mangaTitle);
    const lastLine = last && [last.chapterTitle, last.total ? `Page ${Number(last.page) + 1 || 1} of ${last.total}` : null].filter(Boolean).join(' · ');
    section.append(el('aside', { class: 'reading-appearance-preview', 'aria-label': 'Live appearance preview' },
      el('span', { class: 'reading-preview-marker', 'aria-hidden': 'true' }),
      el('span', { class: 'reading-preview-label' }, 'Live preview'),
      el('h3', null, lastTitle || 'Continue reading'),
      el('p', null, lastLine || 'Your last chapter shows here once you start reading.')));
  }
  section.append(settingRow('Theme', 'System follows your OS setting and switches live.',
    segmented([{ value: 'SYSTEM', label: 'System' }, { value: 'DARK', label: 'Dark' }, { value: 'LIGHT', label: 'Light' }],
      ['SYSTEM', 'LIGHT', 'DARK'].includes(prefs.appearance) ? prefs.appearance : 'DARK',
      async (v) => await platform.mutate(() => store.set({ appearance: v })))));
  section.append(settingRow('Cover grid density', 'How many covers fit per row in Library, Sources and Search.',
    segmented([{ value: 'S', label: 'Compact' }, { value: 'M', label: 'Comfort' }, { value: 'L', label: 'Large' }], prefs.gridSize || 'M', async (v) => await platform.mutate(() => store.set({ gridSize: v })))));
  section.append(settingRow('Dark style', 'Pure black saves OLED power; Soft uses the warm paper surfaces.',
    segmented([{ value: 'BLACK', label: 'Pure black' }, { value: 'SOFT', label: 'Soft' }], prefs.darkStyle === 'SOFT' ? 'SOFT' : 'BLACK', async (v) => await platform.mutate(() => store.set({ darkStyle: v })))));
  section.append(settingRow('Interface scale', 'Overall size of text and controls.',
    segmented([{ value: 'S', label: 'Small' }, { value: 'M', label: 'Default' }, { value: 'L', label: 'Large' }], ['S', 'L'].includes(prefs.uiScale) ? prefs.uiScale : 'M', async (v) => await platform.mutate(() => store.set({ uiScale: v })))));
  section.append(settingRow('Show titles under covers', null,
    switchToggle(prefs.showCardTitles !== false, async (v) => await platform.mutate(() => store.set({ showCardTitles: v })))));
  section.append(settingRow('Compact sidebar', 'Icon-only navigation rail on desktop — more room for content.',
    switchToggle(prefs.navRail === true, async (v) => await platform.mutate(() => store.set({ navRail: v })))));
  section.append(settingRow('Background blur effects', 'Frosted-glass surfaces. Turn off on low-power devices.',
    switchToggle(prefs.noBlur !== true, async (v) => await platform.mutate(() => store.set({ noBlur: !v })))));
  section.append(settingRow('Reduce motion', 'Minimise page and interface animations.',
    switchToggle(prefs.reduceMotion === true, async (v) => await platform.mutate(() => store.set({ reduceMotion: v })))));
  const appearance = prefs.appearance === 'LIGHT' ? 'LIGHT' : 'DARK';
  const cards = el('div', { class: 'scheme-cards' });
  // Any unknown/legacy stored value (old 'wallpaper'/'auto', raw hex) → default Rose.
  const knownIds = new Set(COLOR_SCHEMES.map((s) => s.id));
  const isCustomHex = /^#[0-9a-fA-F]{6}$/.test(prefs.accent);
  // Custom hex accent → no scheme card is selected.
  const selectedId = knownIds.has(prefs.accent) ? prefs.accent : (isCustomHex ? null : 'rose');
  const clearActive = () => { for (const child of Array.from(cards.children)) child.classList.remove('active'); };
  for (const scheme of COLOR_SCHEMES) {
    cards.appendChild(schemeCard(scheme, {
      active: scheme.id === selectedId,
      appearance,
      onChoose: async (node) => { await platform.mutate(() => store.set({ accent: scheme.id })); clearActive(); node.classList.add('active'); },
    }));
  }
  section.append(field('Color scheme', cards, 'Rose is the default accent.'));

  // Custom accent — any hex color, overrides the scheme (resolveAccent honours
  // raw hex values directly).
  const isCustom = isCustomHex;
  const picker = el('input', {
    type: 'color', class: 'accent-picker',
    value: isCustom ? prefs.accent : resolveAccent(selectedId || 'rose', appearance),
  });
  // Re-render the whole Appearance section so the 'Use scheme' revert
  // affordance appears immediately; store.set re-themes live via resolveAccent
  // (no full-page reload).
  const rerender = () => section.replaceWith(buildAppearance());
  picker.addEventListener('change', async () => { await platform.mutate(() => store.set({ accent: picker.value })); rerender(); });
  section.append(settingRow('Custom accent', 'Overrides the color scheme with a color you pick.',
    el('div', { class: 'row', style: { gap: '10px' } },
      picker,
      isCustom ? btn('Use scheme', { variant: 'ghost', onClick: async () => { await platform.mutate(() => store.set({ accent: 'rose' })); rerender(); } }) : null,
    )));
  return section;
}

function buildReader() {
  const prefs = store.get();
  const r = prefs.reader || {};
  const section = el('section', { class: 'settings-section' });
  section.append(settingRow('Default reading mode', 'New manga open in this mode; each title remembers its own override.', segmented([{ value: 'WEBTOON', label: 'Webtoon' }, { value: 'PAGED', label: 'Paged' }, { value: 'PAGED_RTL', label: 'Paged RTL' }, { value: 'VERTICAL', label: 'Vertical pages' }], r.mode, async (v) => await platform.mutate(() => store.set({ reader: { mode: v } })))));
  section.append(settingRow('Image fit', null, segmented([{ value: 'WIDTH', label: 'Width' }, { value: 'HEIGHT', label: 'Height' }], r.fit, async (v) => await platform.mutate(() => store.set({ reader: { fit: v } })))));
  section.append(settingRow('Prefetch next chapter', 'Load the next chapter’s pages in the background while you read.', switchToggle(r.prefetch, async (v) => await platform.mutate(() => store.set({ reader: { prefetch: v } })))));

  const sliderRow = (label, sub, min, max, step, value, fmtVal, onChange) => {
    const valOut = el('span', { class: 'counter' }, fmtVal(value));
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value), style: { width: '100%' } });
    input.addEventListener('input', () => { valOut.textContent = fmtVal(Number(input.value)); onChange(Number(input.value)); });
    m3Range(input);
    return el('div', { class: 'field', style: { margin: '6px 0 10px' } },
      el('div', { class: 'row', style: { justifyContent: 'space-between' } },
        el('div', null, el('label', null, label), sub ? el('div', { class: 'sub', style: { color: 'var(--text-faint)', fontSize: '12.5px' } }, sub) : null),
        valOut),
      input);
  };
  section.append(sliderRow('Default webtoon width', 'Column width on desktop; phones always use the full width.', 30, 100, 5,
    Math.min(100, Math.max(30, Number(r.webtoonWidth) || 70)), (v) => `${v}%`, async (v) => await platform.mutate(() => store.set({ reader: { webtoonWidth: v } }))));
  section.append(sliderRow('Auto-scroll speed', 'Default hands-free reading speed (a / space in the reader).', 1, 10, 1,
    Math.min(10, Math.max(1, Number(r.autoScrollLevel) || 4)), (v) => `${v}/10`, async (v) => await platform.mutate(() => store.set({ reader: { autoScrollLevel: v } }))));
  section.append(settingRow('Keep screen awake', 'Keep the display on while you read.',
    switchToggle(r.keepAwake !== false, async (v) => await platform.mutate(() => store.set({ reader: { keepAwake: v } })))));
  section.append(settingRow('Tap to turn pages', 'Paged modes: tapping the left/right edges turns the page.',
    switchToggle(r.tapZones !== false, async (v) => await platform.mutate(() => store.set({ reader: { tapZones: v } })))));
  section.append(settingRow('Roll chapters at the edges', 'Webtoon: scrolling past the last page (or above the first) moves between chapters.',
    switchToggle(r.edgeGestures !== false, async (v) => await platform.mutate(() => store.set({ reader: { edgeGestures: v } })))));
  return section;
}

// Experimental HUB: a master gate + collapsed nav rows that drill into the
// Translation and Colorization sub-pages (recursive settings). The gate also
// controls the reader (see reader.js): while off, translate/colorize toggles
// never appear or apply, and the rows here are disabled.
function buildExperimental() {
  const enabled = store.get().experimental === true;
  const section = el('section', { class: 'settings-section experimental' });
  const rerender = () => section.replaceWith(buildExperimental());

  section.append(el('div', { class: 'exp-banner' + (enabled ? ' on' : '') },
    el('span', { class: 'exp-banner-icon' }, icon('flask')),
    el('div', { class: 'exp-banner-text' },
      el('div', { class: 'exp-banner-title' }, 'Experimental features'),
      el('div', { class: 'exp-banner-sub' },
        'On-device AI translation and colorization. Beta — everything runs in your browser; models download on first use and results can be slow or imperfect.'),
    ),
    switchToggle(enabled, async (v) => { await platform.mutate(() => store.set({ experimental: v })); rerender(); }),
  ));

  if (!enabled) {
    section.append(el('p', { class: 'exp-hint' }, 'Turn on experimental features to open translation and colorization.'));
  }

  // Collapsed feature rows → each opens its own sub-page.
  const nav = el('div', { class: 'settings-nav exp-nav' });
  for (const [id, child] of Object.entries(EXP_CHILDREN)) {
    nav.appendChild(navRow(child.name, child.sub, child.icon,
      () => router.navigate('settings', { s: 'experimental', sub: id }), !enabled));
  }
  section.append(nav);

  // Shared model storage (used by both features).
  section.append(el('h2', { class: 'exp-h2' }, el('span', { class: 'exp-h2-icon' }, icon('download')), 'Storage'));
  section.append(expModelStorageRow());

  return section;
}

// Downloaded-models storage row (shared by translation + colorization).
function expModelStorageRow() {
  const usage = el('span', { class: 'hint' }, 'Calculating…');
  (async () => {
    try {
      const cache = await caches.open('nyora-tl-models');
      const keys = await cache.keys();
      let bytes = 0, measured = 0;
      // Counting downloads must never read hundreds of MB of model bodies.
      for (const req of keys) {
        const res = await cache.match(req);
        const size = Number(res?.headers.get('content-length'));
        if (size > 0) { bytes += size; measured++; }
      }
      usage.textContent = keys.length
        ? `${keys.length} file${keys.length === 1 ? '' : 's'}${measured === keys.length ? ` · ${(bytes / 1024 / 1024).toFixed(0)} MB` : ' downloaded'}`
        : 'No models downloaded yet';
    } catch { usage.textContent = 'Unavailable'; }
  })();
  return settingRow('Downloaded models', usage,
    btn('Delete', {
      variant: 'ghost', class: 'btn-danger',
      onClick: async () => {
        if (!(await confirmDialog('Delete all downloaded AI models? They download again the next time you use translation or colorization.', { title: 'Delete downloaded models', confirmLabel: 'Delete models' }))) return;
        try { await caches.delete('nyora-tl-models'); usage.textContent = 'No models downloaded yet'; toast('Models deleted'); }
        catch { toast('Could not delete models'); }
      },
    }));
}

// Experimental → Translation sub-page.
function buildExpTranslation() {
  const r = store.get().reader || {};
  const section = el('section', { class: 'settings-section' });
  const select = (opts, val, onChange) => menuSelect(opts, val, onChange);

  section.append(settingRow('Translate pages',
    { info: 'Show manga pages with speech bubbles translated in place. Runs on-device — pages never leave your browser. Also toggleable per manga in the reader. Models download on first use (Japanese ~123 MB; Chinese/English ~32 MB; Korean ~24 MB).' },
    switchToggle(r.translate, async (v) => await platform.mutate(() => store.set({ reader: { translate: v } })))));
  section.append(settingRow('Translate from',
    { info: 'Text-recognition language. Auto follows the manga source’s language.' },
    select(TL_SOURCES, r.translateFrom || 'auto', async (v) => await platform.mutate(() => store.set({ reader: { translateFrom: v } })))));
  section.append(settingRow('Translate to', null,
    select(TL_LANGS, r.translateTo || 'en', async (v) => await platform.mutate(() => store.set({ reader: { translateTo: v } })))));

  // Not under "AI refinement": the glossary now rewrites names before the plain
  // machine translation too, so it works with no API key at all.
  section.append(settingRow('Character names',
    { info: 'Look the series up on MangaBaka/AniList and its Fandom wiki, detect which characters actually appear on each page, and use their canonical names — e.g. 早川アキ → Aki Hayakawa — instead of letting the translator invent a reading. Works on its own with no API key, and also improves AI refinement.' },
    switchToggle(store.get().aiFandom === true, async (v) => await platform.mutate(() => store.set({ aiFandom: v })))));

  section.append(el('h3', { class: 'exp-h3' }, 'AI refinement'));
  const AI_PLACEHOLDERS = {
    openai: { endpoint: 'https://api.openai.com/v1', model: 'gpt-5.6-sol', key: 'sk-…' },
    anthropic: { endpoint: 'https://api.anthropic.com', model: 'claude-fable-5', key: 'sk-ant-…' },
  };
  const aiInputs = {};
  const aiField = (label, key, type) => {
    const input = el('input', { class: 'input', type, autocomplete: 'off', spellcheck: 'false' });
    input.value = store.get()[key] || '';
    input.addEventListener('change', async () => { await platform.mutate(() => store.set({ [key]: input.value.trim() })); toast('Saved'); });
    aiInputs[key] = input;
    return settingRow(label, key === 'aiEndpoint' || key === 'aiModel'
      ? { info: (key === 'aiEndpoint' && platform.copy.aiEndpointInfo) || 'Leave empty to use the provider default.' } : null, input);
  };
  const paintAiPlaceholders = (provider) => {
    const ph = AI_PLACEHOLDERS[provider] || AI_PLACEHOLDERS.openai;
    if (aiInputs.aiEndpoint) aiInputs.aiEndpoint.placeholder = ph.endpoint;
    if (aiInputs.aiModel) aiInputs.aiModel.placeholder = ph.model;
    if (aiInputs.aiApiKey) aiInputs.aiApiKey.placeholder = ph.key;
  };
  section.append(settingRow('API style',
    { info: platform.copy.aiRefineInfo || 'Refine each translated page with a language model for coherence. OpenAI style covers OpenAI, OpenRouter, Groq and local Ollama; Anthropic covers Claude. Leave the API key empty to disable. The key is stored only in this browser.' },
    segmented([{ value: 'openai', label: 'OpenAI' }, { value: 'anthropic', label: 'Anthropic' }],
      store.get().aiProvider === 'anthropic' ? 'anthropic' : 'openai',
      async (v) => { await platform.mutate(() => store.set({ aiProvider: v })); paintAiPlaceholders(v); })));
  section.append(aiField('API endpoint', 'aiEndpoint', 'url'));
  section.append(aiField('API key', 'aiApiKey', 'password'));
  section.append(aiField('Model', 'aiModel', 'text'));
  paintAiPlaceholders(store.get().aiProvider === 'anthropic' ? 'anthropic' : 'openai');

  section.append(el('h3', { class: 'exp-h3' }, 'Storage'));
  section.append(expModelStorageRow());
  return section;
}

// Experimental → Colorization sub-page. The model is 59 MB, so it is
// downloaded EXPLICITLY here (with a progress bar) and the Colorize toggle stays
// locked until it's cached — no surprise model download in the reader.
function buildExpColorization() {
  const r = store.get().reader || {};
  const section = el('section', { class: 'settings-section' });

  // Colorize toggle — locked until the model is present.
  const czToggle = switchToggle(r.colorize === true, async (v) => await platform.mutate(() => store.set({ reader: { colorize: v } })));
  const czInput = czToggle.querySelector('input');
  czInput.disabled = true;
  const czRow = settingRow('Colorize pages',
    { info: 'Colour black-and-white pages on this device with manga-colorization-v2, a model trained on manga and anime art. Download the model below to turn this on.' },
    czToggle);
  czRow.classList.add('is-locked');
  section.append(czRow);

  // ── Model download, with a real progress bar ──
  const state = el('div', { class: 'sub' }, 'Checking…');
  const fill = el('span', { style: { width: '0%' } });
  const bar = el('div', { class: 'progress exp-dl-bar', style: { display: 'none' } }, fill);
  const dlBtn = btn('Download', { variant: 'accent', class: 'btn-sm', icon: 'install', onClick: () => startDownload() });
  section.append(el('div', { class: 'setting-row exp-model-row' },
    el('div', { class: 'row-main' },
      el('div', { class: 'name' }, 'Colorization model'),
      state,
      bar,
    ),
    el('div', { class: 'row-actions' }, dlBtn),
  ));

  function setReady(ready) {
    czInput.disabled = !ready;
    czRow.classList.toggle('is-locked', !ready);
    bar.style.display = 'none';
    if (ready) {
      state.textContent = 'Downloaded — manga-colorization-v2 (59 MB), cached on this device.';
      dlBtn.style.display = 'none';
    } else {
      state.textContent = 'manga-colorization-v2 · 59 MB — download once to enable colorization.';
      dlBtn.style.display = '';
      dlBtn.disabled = false;
    }
  }

  async function startDownload() {
    dlBtn.disabled = true;
    bar.style.display = '';
    fill.style.width = '0%';
    state.textContent = 'Downloading… 0%';
    try {
      await downloadColorizeModel((pct) => {
        fill.style.width = pct + '%';
        state.textContent = `Downloading… ${pct}%`;
      });
      toast('Colorization model ready');
      setReady(true);
    } catch (e) {
      state.textContent = `Download failed${e && e.message ? ': ' + e.message : ''}. Tap Download to retry.`;
      bar.style.display = 'none';
      dlBtn.disabled = false;
    }
  }

  colorizeModelReady().then(setReady).catch(() => setReady(false));

  // Credit the people whose work this runs on, and link both the original
  // model and the ONNX export actually downloaded. No claims beyond what the
  // pipeline does — the denoising step this used to describe was removed.
  section.append(el('p', { class: 'exp-note' },
    'Runs entirely on this device — pages never leave your browser. Line art stays '
    + 'crisp because only colour comes from the model; the original page supplies '
    + 'the luminance. Colour is generated at a lower resolution and upscaled, so '
    + 'expect soft or occasionally wrong hues — this is a beta.'));

  section.append(el('p', { class: 'exp-note' },
    'Model: ',
    el('a', { href: 'https://github.com/qweasdd/manga-colorization-v2', target: '_blank', rel: 'noopener noreferrer' },
      'manga-colorization-v2'),
    ' by qweasdd (MIT). ONNX build from ',
    el('a', { href: 'https://github.com/Nyora-Manga/manga-colorization-v2-onnx', target: '_blank', rel: 'noopener noreferrer' },
      'Nyora-Manga/manga-colorization-v2-onnx'),
    '. Inference by ',
    el('a', { href: 'https://github.com/microsoft/onnxruntime', target: '_blank', rel: 'noopener noreferrer' },
      'ONNX Runtime'),
    ' (MIT).'));

  section.append(el('h3', { class: 'exp-h3' }, 'Storage'));
  section.append(expModelStorageRow());
  return section;
}

function buildContent() {
  const prefs = store.get();
  const section = el('section', { class: 'settings-section' });
  const addAdultButton = btn('Add adult sources', {
    onClick: async () => {
      addAdultButton.disabled = true;
      try {
        const { added } = await api.installNsfwSources();
        toast(added ? `Added ${added} adult source${added === 1 ? '' : 's'}` : 'Adult sources are already installed');
        window.dispatchEvent(new CustomEvent('nyora:sources-synced'));
      } catch (error) { toast(error.message); }
      finally { addAdultButton.disabled = false; }
    },
  });
  const addAdultRow = settingRow('Adult source catalogue',
    'Add all available adult sources, including any excluded by an earlier setup. Individual sources can be removed in Sources → Source catalogue.', addAdultButton);
  addAdultRow.style.display = prefs.showNsfw ? '' : 'none';
  section.append(settingRow('Show 18+ sources', 'Show adult sources in Sources and Search. Sources hidden by setup are restored; manually removed sources stay removed.',
    switchToggle(prefs.showNsfw, async (v) => {
      await platform.mutate(() => store.set({ showNsfw: v }));
      addAdultRow.style.display = v ? '' : 'none';
      if (v) {
        try { await api.enableSetupNsfwSources(); }
        catch (error) { toast(error.message); }
      }
      window.dispatchEvent(new CustomEvent('nyora:sources-synced'));
    })));
  section.append(addAdultRow);
  section.append(settingRow('Keep 18+ out of history', 'Don’t save adult manga to your reading history.', switchToggle(prefs.noNsfwHistory, async (v) => await platform.mutate(() => store.set({ noNsfwHistory: v })))));
  section.append(settingRow('Incognito mode', 'Pause reading history entirely — nothing you open is recorded until this is turned off.', switchToggle(prefs.incognito, async (v) => { await platform.mutate(() => store.set({ incognito: v })); toast(v ? 'Incognito on — history paused' : 'Incognito off'); })));
  section.append(settingRow('Universal search scope', 'Pinned searches only the sources you pinned in Sources (faster, curated); All installed searches everything.',
    segmented([{ value: 'pinned', label: 'Pinned' }, { value: 'all', label: 'All installed' }], prefs.searchScope === 'all' ? 'all' : 'pinned', async (v) => await platform.mutate(() => store.set({ searchScope: v })))));
  section.append(settingRow(
    'Languages & sources',
    'Choose your languages and content preference again, then reinstall the matching sources.',
    btn('Re-run setup', {
      onClick: () => showPreferences({
        // Push the reseeded sources to the cloud when signed in.
        migrate: sync.status().isAuthenticated,
        onDone: () => {
          try { window.dispatchEvent(new CustomEvent('nyora:sources-synced')); } catch { /* no DOM */ }
          toast('Sources updated');
        },
      }),
    }),
  ));
  return section;
}

export default { meta, render };
