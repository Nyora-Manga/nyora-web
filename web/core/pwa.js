// core/pwa.js — the installable web app: service worker registration and the
// install banner. A host that installs and updates the app itself (the desktop)
// supplies this module with no-op versions.
import { el, btn, $ } from './ui.js';

// PWA: register the service worker (no-op in dev/insecure contexts).
// updateViaCache:'none' forces the browser to revalidate sw.js on every check,
// and an auto-reload on controllerchange means new deploys take effect on the
// next load instead of getting stuck behind a stale cached build.
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // Local development uses the service worker too: sw.js serves same-origin
  // code network-first on localhost (edits are never stale) while still
  // injecting the COOP/COEP headers the translator needs for wasm threads.
  // Do NOT tear it down / clear caches here — the old localhost teardown wiped
  // 'nyora-tl-models' on every reload, re-downloading ~125 MB of AI models.
  // If this page is already controlled by a SW, a controllerchange means a NEW
  // worker took over (an update) — reload once so the fresh app/assets are used.
  const wasControlled = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (wasControlled && !reloaded) { reloaded = true; location.reload(); }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => { try { reg.update(); } catch { /* ignore */ } })
      .catch(() => { /* ignore */ });
  });
}

// ── PWA install prompt ───────────────────────────────────────────────────────
// Chrome/Edge/Android fire `beforeinstallprompt` when the app is installable.
// Stash it and offer a dismissible banner; the native chooser opens on tap. Once
// installed (or dismissed) we never nag again.
export function setupInstallPrompt() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone) return;
  let deferred = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    if (localStorage.getItem('nyora.install.dismissed') === '1') return;
    showBanner();
  });
  window.addEventListener('appinstalled', () => {
    localStorage.setItem('nyora.install.dismissed', '1');
    const b = $('.install-banner'); if (b) b.remove();
  });

  function showBanner() {
    if ($('.install-banner')) return;
    const banner = el('div', { class: 'install-banner' },
      el('img', { src: '/icon.png', class: 'install-banner-icon', alt: '' }),
      el('div', { class: 'install-banner-text' },
        el('strong', {}, 'Install Nyora'),
        el('span', {}, 'Add it to your home screen — full-screen and offline-ready.'),
      ),
      el('div', { class: 'install-banner-actions' },
        btn('Later', { variant: 'ghost', onClick: dismiss }),
        btn('Install', { variant: 'accent', onClick: doInstall }),
      ),
    );
    document.body.appendChild(banner);
    requestAnimationFrame(() => banner.classList.add('show'));
  }
  async function doInstall() {
    const b = $('.install-banner'); if (b) b.remove();
    if (!deferred) return;
    deferred.prompt();
    try { await deferred.userChoice; } catch { /* ignore */ }
    deferred = null;
  }
  function dismiss() {
    localStorage.setItem('nyora.install.dismissed', '1');
    const b = $('.install-banner');
    if (b) { b.classList.remove('show'); setTimeout(() => b.remove(), 250); }
  }
}
