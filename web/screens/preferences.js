// Nyora Web — the preferences card: languages, 18+ content and the matching
// sources. Shown after the first-run welcome (screens/welcome.js) and on its own
// from Settings' "Re-run setup".

import { el, spinner, langCode, languageOptions, schemeCard, segmented } from '../core/ui.js';
import sync from '../core/sync.js';
import api from '../core/api.js';
import { store, COLOR_SCHEMES } from '../core/store.js';
import { platform } from '../core/platform.js';

// Build the preferences UI into `card` and wire the CTA to apply the choices
// (showNsfw + seed the matching installed sources), optionally migrate to the
// cloud, then call onDone(). Shared by first-run onboarding (welcome) and the
// "Re-run setup" action in Settings.
export function populatePreferencesCard(card, opts = {}) {
  const {
    migrate = false,
    kicker = 'You’re in',
    title = 'Set up your shelf',
    sub = 'Choose your languages and content preference — we’ll line up the matching sources. You can change any of this later in Settings.',
    cta = 'Start reading',
    onDone,
  } = opts;

  let show18 = !!store.get().showNsfw;   // reflect the current pref (matters on re-run)
  const selected = new Set();            // empty ⇒ all languages

  card.append(
    el('div', { class: 'wlc-prefs-head' },
      el('div', { class: 'wlc-prefs-kicker' }, kicker),
      el('h2', { class: 'wlc-prefs-title' }, title),
      el('p', { class: 'wlc-prefs-sub' }, sub)),
    el('div', { class: 'wlc-prefs-loading' }, spinner()),
  );

  try {
    const gsap = window.gsap;
    if (gsap && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      gsap.fromTo(card, { y: 24, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.6, ease: 'power3.out' });
    }
  } catch { /* optional polish */ }

  const matchIds = (entries) => entries
    .filter((e) => (selected.size === 0 || selected.has(langCode(e))) && (show18 || !e.isNsfw))
    .map((e) => e.id);

  async function applyAndFinish(entries) {
    try {
      await platform.mutate(() => store.set({ showNsfw: show18 }));
      let ids = matchIds(entries);
      // Never leave an empty shelf (e.g. a language with only adult sources while
      // 18+ is off) — fall back to everything matching the 18+ rule.
      if (!ids.length) ids = entries.filter((e) => show18 || !e.isNsfw).map((e) => e.id);
      const deferredNsfwIds = show18 ? [] : entries.filter((e) =>
        e.isNsfw && (selected.size === 0 || selected.has(langCode(e)))).map((e) => e.id);
      await api.setInstalledSources(ids, { deferredNsfwIds });
      // Signed-in / new account → push the freshly-seeded prefs + library up.
      if (migrate) { try { await sync.syncNow(); } catch { /* best-effort */ } }
    } catch { /* proceed regardless — defaults remain */ }
    if (onDone) onDone();
  }

  function buildBody(entries) {
    const loading = card.querySelector('.wlc-prefs-loading');
    if (loading) loading.remove();

    const nsfwInput = el('input', { type: 'checkbox', 'aria-label': 'Show 18+ sources' });
    nsfwInput.checked = show18;
    nsfwInput.addEventListener('change', () => { show18 = nsfwInput.checked; renderCount(); });
    const nsfwRow = el('div', { class: 'wlc-pref-row' },
      el('div', { class: 'wlc-pref-row-main' },
        el('div', { class: 'wlc-pref-row-title' }, 'Show 18+ sources'),
        el('div', { class: 'wlc-pref-row-sub' }, 'Include adult-only sources in Explore & search.')),
      el('label', { class: 'switch' }, nsfwInput, el('span', { class: 'slider' })),
    );

    const chips = new Map();
    const allChip = el('button', {
      class: 'wlc-lang-chip', type: 'button',
      onClick: () => { selected.clear(); paint(); renderCount(); },
    }, 'All languages');
    const grid = el('div', { class: 'wlc-lang-grid' }, allChip);
    for (const o of languageOptions(entries)) {
      const c = el('button', {
        class: 'wlc-lang-chip', type: 'button',
        onClick: () => {
          if (selected.has(o.code)) selected.delete(o.code); else selected.add(o.code);
          paint(); renderCount();
        },
      }, el('span', null, o.label), el('span', { class: 'wlc-lang-count' }, String(o.count)));
      chips.set(o.code, c);
      grid.appendChild(c);
    }
    function paint() {
      const allOn = selected.size === 0;
      allChip.classList.toggle('active', allOn);
      allChip.setAttribute('aria-pressed', allOn ? 'true' : 'false');
      for (const [code, c] of chips) {
        const on = selected.has(code);
        c.classList.toggle('active', on);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    paint();

    const countLine = el('div', { class: 'wlc-prefs-count' });
    function renderCount() {
      const n = matchIds(entries).length || entries.filter((e) => show18 || !e.isNsfw).length;
      countLine.textContent = `${n} source${n === 1 ? '' : 's'} will be added`;
    }
    renderCount();

    const startBtn = el('button', { class: 'wlc-google', type: 'button' }, el('span', null, cta));
    startBtn.addEventListener('click', () => {
      startBtn.disabled = true;
      startBtn.classList.add('is-busy');
      applyAndFinish(entries);
    });

    // Appearance — applied LIVE so the pick gives instant feedback (the CTA
    // and accents on this very card recolor as you tap).
    const prefsNow = store.get();
    let theme = ['SYSTEM', 'LIGHT', 'DARK'].includes(prefsNow.appearance) ? prefsNow.appearance : 'DARK';
    const themeSeg = segmented(
      [{ label: 'System', value: 'SYSTEM' }, { label: 'Dark', value: 'DARK' }, { label: 'Light', value: 'LIGHT' }],
      theme,
      async (v) => {
        theme = v;
        await platform.mutate(() => store.set({ appearance: v }));
        paintSchemeCards(); // card previews depend on the effective theme
        syncThemeAria();
      });
    themeSeg.classList.add('wlc-theme-seg');
    const syncThemeAria = () => {
      for (const c of themeSeg.children) c.setAttribute('aria-pressed', c.classList.contains('active') ? 'true' : 'false');
    };
    syncThemeAria();
    // Colour schemes as the same preview cards Settings uses.
    const swatches = el('div', { class: 'scheme-cards wlc-scheme-cards' });
    function paintSchemeCards() {
      const effective = theme === 'SYSTEM'
        ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'LIGHT' : 'DARK')
        : theme;
      const current = COLOR_SCHEMES.some((s) => s.id === store.get().accent) ? store.get().accent : 'sakura';
      swatches.replaceChildren(...COLOR_SCHEMES.map((s) => schemeCard(s, {
        active: s.id === current,
        appearance: effective,
        onChoose: async (node) => {
          await platform.mutate(() => store.set({ accent: s.id }));
          for (const c of swatches.children) c.classList.remove('active');
          node.classList.add('active');
        },
      })));
    }
    paintSchemeCards();

    // Head fixed; sections scroll; foot (count + CTA) pinned so the CTA is always
    // reachable even with a long language list.
    const body = el('div', { class: 'wlc-prefs-body' },
      el('div', { class: 'wlc-prefs-section' },
        el('div', { class: 'wlc-prefs-label' }, 'Appearance'),
        el('p', { class: 'wlc-prefs-hint' }, 'Theme and accent colour — applied instantly; fine-tune later in Settings.'),
        themeSeg,
        swatches),
      el('div', { class: 'wlc-prefs-section' }, nsfwRow),
      el('div', { class: 'wlc-prefs-section' },
        el('div', { class: 'wlc-prefs-label' }, 'Languages'),
        el('p', { class: 'wlc-prefs-hint' }, 'Pick the languages you read, or keep “All languages”.'),
        grid),
      el('div', { class: 'wlc-prefs-section' },
        el('div', { class: 'wlc-prefs-label' }, 'Good to know'),
        el('ul', { class: 'wlc-prefs-tips' },
          el('li', null, 'Tap the heart to favourite a series'),
          el('li', null, 'Pin your go-to sources to search them first'),
          el('li', null, platform.copy.preferencesSyncTip || 'Sign in on any device to pick up where you left off'))),
    );
    card.append(body, el('div', { class: 'wlc-prefs-foot' }, countLine, startBtn));
  }

  api.catalog()
    .then((res) => buildBody((res && res.entries) || []))
    .catch(() => {
      const loading = card.querySelector('.wlc-prefs-loading');
      if (loading) loading.remove();
      const startBtn = el('button', { class: 'wlc-google', type: 'button' }, el('span', null, cta));
      startBtn.addEventListener('click', () => { if (onDone) onDone(); });
      card.append(el('div', { class: 'wlc-prefs-foot' }, startBtn));
    });
}

// Open the preferences step on its own — used by Settings' "Re-run setup" so the
// user can re-pick languages / 18+ and reseed their sources without a fresh
// onboarding. Mounts a lightweight overlay; onDone fires after apply + close.
export function showPreferences(opts = {}) {
  const card = el('div', { class: 'wlc-prefs' });
  const overlay = el('div', {
    class: 'wlc wlc-prefs-only', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Preferences',
  },
    el('div', { class: 'wlc-sky', 'aria-hidden': 'true' },
      el('span', { class: 'wlc-glow wlc-glow-1' }),
      el('span', { class: 'wlc-glow wlc-glow-2' }),
      el('span', { class: 'wlc-vignette' })),
    el('div', { class: 'wlc-prefs-stage' }, card),
  );
  document.documentElement.classList.add('wlc-open');
  document.body.appendChild(overlay);
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    overlay.classList.add('is-leaving');
    document.documentElement.classList.remove('wlc-open');
    setTimeout(() => overlay.remove(), 380);
  };
  // Dismiss without applying: click the backdrop or press Esc.
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  populatePreferencesCard(card, {
    kicker: 'Preferences',
    title: 'Languages & sources',
    sub: 'Re-pick the languages you read and your content preference — this reseeds your installed sources.',
    cta: 'Save & apply',
    ...opts,
    onDone: () => { close(); if (opts.onDone) opts.onDone(); },
  });
}

export default { showPreferences };
