// screens/settings-sections.js — the Settings sections a host may supply itself:
// Downloads, Cloud Sync, Tracking, Backup & Data, Advanced and About. The desktop
// replaces this module with its own (native accounts, portable backups and
// runtime controls); settings.js names and orders the sections either way.
import { el, toast, btn, confirmDialog, icon, segmented, stepper, m3Switch, modal, spinner } from '../core/ui.js';
import library from '../core/library.js';
import { downloads } from '../core/downloads.js';
import sync from '../core/sync.js';
import tracking from '../core/tracking.js';
import { field, settingRow } from './settings-ui.js';

// Each section's sub-line on the Settings hub and the function that builds its page.
export const sections = {
  downloads: { sub: 'Format, parallel downloads and offline storage', build: buildDownloads },
  sync: { sub: 'Account, sync and restore', build: buildSync },
  tracking: { sub: 'AniList, MyAnimeList and MangaBaka', build: buildTracking },
  backup: { sub: 'Export, import and clear data', build: buildBackupData },
  advanced: { sub: 'Storage, caches and servers', build: buildAdvanced },
  about: { sub: 'Version, links and credits', build: buildAbout },
};

function dlBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(v) / Math.log(1024)));
  return `${(v / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${units[i]}`;
}

function buildDownloads() {
  const s = downloads.getSettings();
  const section = el('section', { class: 'settings-section' });

  section.append(settingRow('Archive format', 'CBZ opens in comic readers; ZIP is the same file, renamed.',
    segmented([{ label: 'CBZ', value: 'CBZ' }, { label: 'ZIP', value: 'ZIP' }], s.format,
      (v) => { downloads.saveSettings({ format: v }); toast(`Saving as ${v}`); })));

  section.append(settingRow('Concurrent chapters', 'Chapters downloaded in parallel.',
    stepper({ value: s.maxConcurrent, min: 1, max: 5, onChange: (v) => downloads.saveSettings({ maxConcurrent: v }) })));

  section.append(settingRow('Parallel pages', 'Page images fetched at once per chapter.',
    stepper({ value: s.imageConcurrency, min: 1, max: 8, onChange: (v) => downloads.saveSettings({ imageConcurrency: v }) })));

  section.append(settingRow('Retries per page', 'Re-attempts before a page is skipped.',
    stepper({ value: s.retries, min: 0, max: 5, onChange: (v) => downloads.saveSettings({ retries: v }) })));

  section.append(settingRow('Keep for offline reading', 'Store downloaded chapters in this browser.',
    m3Switch(s.keepOffline, (on) => {
      downloads.saveSettings({ keepOffline: on });
      if (!on) toast('New downloads will not be kept offline');
    })));

  section.append(settingRow('Auto-save to device', 'Also download each finished file to your computer.',
    m3Switch(s.saveToDevice, (on) => downloads.saveSettings({ saveToDevice: on }))));

  // Offline storage usage + clear actions.
  const usage = el('div', { class: 'sub' });
  const refresh = () => {
    const c = downloads.counts();
    const parts = [];
    if (c.completed) parts.push(`${c.completed} chapter${c.completed === 1 ? '' : 's'}`);
    parts.push(dlBytes(c.totalBytes));
    usage.textContent = `${parts.join(' · ')} stored offline`;
  };
  refresh();
  const clearDone = btn('Clear finished', { variant: 'ghost', class: 'btn-sm', icon: 'trash', onClick: async () => { const r = await downloads.clearCompleted(); toast(r.removed ? `Cleared ${r.removed}` : 'Nothing to clear'); refresh(); } });
  const delAll = btn('Delete all', { variant: 'ghost', class: 'btn-sm btn-danger', icon: 'trash', onClick: async () => { if (!(await confirmDialog('Delete every download and its offline files from this browser? This cannot be undone.', { title: 'Delete all downloads', confirmLabel: 'Delete downloads', danger: true }))) return; const r = await downloads.clearAll(); toast(r.removed ? `Deleted ${r.removed}` : 'Nothing to delete'); refresh(); } });
  section.append(el('div', { class: 'setting-row' },
    el('div', { class: 'row-main' }, el('div', { class: 'name' }, 'Offline storage'), usage),
    el('div', { class: 'row-actions' }, clearDone, delAll),
  ));

  return section;
}

function buildBackupData() {
  const section = el('section', { class: 'settings-section' });
  section.append(el('h2', null, 'Backup'));
  section.append(el('p', { class: 'hint', style: { lineHeight: '1.6', margin: '0 0 12px' } },
    'Exports a web-only .json file that the other Nyora apps cannot import. ',
    'To move your library between devices, sign in to the same account under ',
    el('a', {
      href: '#/settings?s=sync',
      style: { color: 'var(--accent)', fontWeight: '650', textDecoration: 'none' },
    }, 'Cloud Sync'),
    ' instead.'));
  const exportBtn = btn('Export', { icon: 'download', onClick: () => {
    try {
      const blob = new Blob([JSON.stringify(library.exportData(), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: `nyora-backup.json` });
      a.click(); URL.revokeObjectURL(url); toast('Exported');
    } catch (e) { toast('Export failed'); }
  }});
  const fileInput = el('input', { type: 'file', accept: '.json', style: { display: 'none' } });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0]; if (!file) return;
    try { library.importData(JSON.parse(await file.text())); toast('Imported'); }
    catch (e) { toast('Import failed'); }
    finally { fileInput.value = ''; }
  });
  const importBtn = btn('Import', { icon: 'update', onClick: () => fileInput.click() });
  section.append(el('div', { class: 'row' }, exportBtn, importBtn, fileInput));
  section.append(el('h2', { style: { marginTop: '28px' } }, 'Data'));
  section.append(settingRow('Clear history', 'Removes your reading history from this browser. Your library, bookmarks and downloads are kept.', btn('Clear', { variant: 'ghost', class: 'btn-danger', onClick: async () => { if (await confirmDialog('Clear your entire reading history? This cannot be undone.', { title: 'Clear history', confirmLabel: 'Clear history', danger: true })) { library.clearHistory(); toast('History cleared'); } } })));
  section.append(settingRow('Erase everything', 'Removes your library, reading history, bookmarks and collections from this browser. This cannot be undone.', btn('Erase', { variant: 'ghost', class: 'btn-danger', onClick: async () => { if (await confirmDialog('Erase your library, reading history, bookmarks and collections from this browser? This cannot be undone.', { title: 'Erase everything', confirmLabel: 'Erase everything', danger: true })) { library.clearAll(); toast('Everything erased'); } } })));
  return section;
}

function buildSync() {
    const section=el('section',{class:'settings-section desktop-sync'}),status=el('p',{class:'desktop-sync-status',role:'status'});
    async function run(action){for(const button of section.querySelectorAll('button'))button.disabled=true;status.textContent='Working…';try{await action();await draw();}catch(error){status.textContent=error.message;for(const button of section.querySelectorAll('button'))button.disabled=false;}}
    async function draw(){const account=sync.status();section.replaceChildren(el('p',{class:'desktop-sync-intro'},account.isAuthenticated?'Merge your library with your account whenever you choose.':'Sign in to sync your library across devices.'),status);status.textContent='';
      const note=el('p',{class:'desktop-sync-note'},'Offline files and website sessions are not synced. They stay in this browser.');
      if(account.isAuthenticated){section.append(el('p',{class:'desktop-sync-account'},'Signed in as '+account.email),el('div',{class:'desktop-sync-actions'},btn('Merge and sync',{variant:'accent',onClick:()=>run(async()=>{await sync.syncNow();toast('Library synced');})}),btn('Sign out',{variant:'ghost',onClick:()=>run(()=>sync.signOut())})),note);return;}
      const email=el('input',{class:'input',type:'email',autocomplete:'email',placeholder:'Email','aria-label':'Email',required:true}),password=el('input',{class:'input',type:'password',autocomplete:'current-password',placeholder:'Password','aria-label':'Password',required:true});
      const form=el('form',{class:'desktop-sync-form'},field('Email',email),field('Password',password),el('div',{class:'desktop-sync-actions'},btn('Sign in',{type:'submit',variant:'accent'}),btn('Create account',{variant:'ghost',onClick:()=>{if(form.reportValidity())run(async()=>{try{await sync.registerAndMigrate(email.value.trim(),password.value);}finally{password.value='';}});}})));
      form.addEventListener('submit',event=>{event.preventDefault();run(async()=>{try{await sync.signInAndFetch(email.value.trim(),password.value);}finally{password.value='';}});});section.append(form,note);
    }
    draw().catch(error=>{status.textContent=error.message;section.append(status);});return section;
  }

async function runSync(working, fn, done, repaint, isRestore) {
  toast(working);
  try {
    await fn();
    if (repaint) repaint();
    toast(done);
    if (isRestore) {
      // Notify other screens (e.g. history.js) that the library has been refreshed.
      window.dispatchEvent(new CustomEvent('nyora:library-restored'));
    }
  } catch (e) {
    toast(e && e.message ? e.message : 'Cloud sync failed');
  }
}

function buildAdvanced() {
  const section = el('section', { class: 'settings-section' });

  // Storage usage + persistence (protects the AI models from quota eviction).
  const usage = el('span', { class: 'hint' }, 'Calculating…');
  const persistState = el('span', { class: 'hint' }, 'Checking…');
  (async () => {
    try {
      const est = await navigator.storage.estimate();
      usage.textContent = `${((est.usage || 0) / 1024 / 1024).toFixed(0)} MB used of ${((est.quota || 0) / 1024 / 1024 / 1024).toFixed(1)} GB`;
    } catch { usage.textContent = 'Unavailable'; }
    try {
      persistState.textContent = (await navigator.storage.persisted()) ? 'Protected. The browser will not clear it automatically.' : 'Not protected. The browser may clear it when space runs low.';
    } catch { persistState.textContent = 'Unavailable'; }
  })();
  section.append(settingRow('Storage used', usage, null));
  section.append(settingRow('Storage protection', persistState,
    btn('Request', {
      variant: 'ghost',
      onClick: async () => {
        try {
          const ok = await navigator.storage.persist();
          persistState.textContent = ok ? 'Protected. The browser will not clear it automatically.' : 'Not protected. The browser may clear it when space runs low.';
          toast(ok ? 'Storage protected' : 'Browser declined — keep using the app and try again');
        } catch { toast('Not supported here'); }
      },
    })));

  // Cached page/cover images (service-worker caches; safe to clear anytime).
  section.append(settingRow('Image & API cache', 'Cached page images and chapter lists for offline reading.',
    btn('Clear', {
      variant: 'ghost',
      onClick: async () => {
        try {
          const keys = await caches.keys();
          const targets = keys.filter((k) => /-img$|-api$|-runtime$|-shell$/.test(k));
          await Promise.all(targets.map((k) => caches.delete(k)));
          toast(`Cleared ${targets.length} cache${targets.length === 1 ? '' : 's'}`);
        } catch { toast('Could not clear caches'); }
      },
    })));

  // Server endpoints (read-only — configured at deploy time in env.js).
  const helper = (typeof window !== 'undefined' && window.NYORA_HELPER_URL) || '—';
  const syncUrl = (typeof window !== 'undefined' && window.NYORA_SYNC_URL) || '—';
  section.append(settingRow('Helper server', 'Source parsing and the image proxy.', el('code', { class: 'hint' }, helper)));
  section.append(settingRow('Sync server', 'Cloud account and library sync.', el('code', { class: 'hint' }, syncUrl)));

  section.append(settingRow('Update app', 'Check for a new version now and reload if one is waiting.',
    btn('Check now', {
      variant: 'ghost',
      onClick: async () => {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) { await reg.update(); toast('Checked — reloading'); setTimeout(() => location.reload(), 600); }
          else location.reload();
        } catch { location.reload(); }
      },
    })));
  section.append(settingRow('Reset all settings', 'Restore every preference to its default. Library, history and bookmarks are kept.',
    btn('Reset', {
      variant: 'ghost', class: 'btn-danger',
      onClick: async () => {
        if (!(await confirmDialog('Reset every setting to its default? Your library, history and bookmarks are kept.', { title: 'Reset all settings', confirmLabel: 'Reset settings', danger: true }))) return;
        try { localStorage.removeItem('nyora.prefs'); location.reload(); } catch { toast('Could not reset'); }
      },
    })));
  return section;
}

function buildAbout() {
  const resources = el('nav', { class: 'desktop-about-links', 'aria-label': 'Application resources' });
  for (const [label, href, glyph] of [
    ['Website', 'https://nyora.xyz', 'globe'],
    ['Project on GitHub', 'https://github.com/Nyora-Manga/nyora-web', 'github'],
    ['Discord', 'https://discord.gg/3ZBHA8RtbR', 'discord'],
    ['License', 'https://www.apache.org/licenses/LICENSE-2.0', 'book'],
  ]) resources.append(el('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'btn btn-ghost' }, icon(glyph), el('span', null, label)));
  return el('section', { class: 'settings-section about-section desktop-about' },
    el('h2', null, 'Nyora'), el('p', { class: 'hint' }, 'Web edition'),
    el('p', null, 'A manga reader with a personal library and offline reading.'), resources);
}

// ── Tracking ─────────────────────────────────────────────────────────────────

function buildTracking() {
  const section = el('section', { class: 'settings-section' });
  const rerender = () => section.replaceWith(buildTracking());
  section.append(el('p', { class: 'exp-hint' },
    'Connect one or more services. Each linked title reports your progress to all of '
    + 'them once per chapter. A service’s toggle pauses it without signing out. Link a '
    + 'title, or change its status, from the Tracking button on its page. Sign-in tokens '
    + 'stay on this device.'));
  for (const t of tracking.TRACKERS) section.append(trackerRow(t, rerender));
  return section;
}

function trackerRow(t, refresh) {
  if (tracking.isConnected(t.slug)) {
    const toggle = m3Switch(tracking.isEnabled(t.slug), (on) => tracking.setEnabled(t.slug, on));
    const signOut = btn('Disconnect', {
      variant: 'ghost', class: 'btn-sm btn-danger',
      onClick: () => { tracking.disconnect(t.slug); toast(`${t.name} disconnected`); refresh(); },
    });
    return el('div', { class: 'setting-row' },
      el('div', { class: 'row-main' },
        el('div', { class: 'name' }, t.name),
        el('div', { class: 'sub' }, 'Connected — scrobbling on chapter open')),
      el('div', { class: 'row-actions', style: { gap: '8px' } }, toggle, signOut));
  }
  if (t.auth === 'password') return trackerPasswordRow(t, refresh);
  const connectBtn = btn('Connect', {
    variant: 'ghost', class: 'btn-sm',
    onClick: async () => {
      connectBtn.disabled = true;
      try { await tracking.connect(t.slug); toast(`${t.name} connected`); refresh(); }
      catch (e) { toast(e && e.message ? e.message : 'Sign-in failed'); connectBtn.disabled = false; }
    },
  });
  return el('div', { class: 'setting-row' },
    el('div', { class: 'row-main' },
      el('div', { class: 'name' }, t.name),
      el('div', { class: 'sub' }, 'Not connected')),
    el('div', { class: 'row-actions' }, connectBtn));
}

function trackerPasswordRow(t, refresh) {
  // Kitsu has no OAuth popup — collect email/password in a proper Material dialog,
  // so its row looks and behaves like the OAuth trackers (a single Connect button).
  const connectBtn = btn('Connect', {
    variant: 'ghost', class: 'btn-sm',
    onClick: () => openPasswordLogin(t, refresh),
  });
  return el('div', { class: 'setting-row' },
    el('div', { class: 'row-main' },
      el('div', { class: 'name' }, t.name),
      el('div', { class: 'sub' }, 'Sign in with your email and password')),
    el('div', { class: 'row-actions' }, connectBtn));
}

function openPasswordLogin(t, refresh) {
  const email = el('input', {
    type: 'email', placeholder: 'you@example.com',
    autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false',
  });
  const pass = el('input', { type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
  const errLine = el('div', {
    style: { color: 'var(--danger, #ef5350)', fontSize: '12.5px', minHeight: '15px', margin: '-8px 0 12px' },
  });
  const loginBtn = btn('Sign in', { variant: 'accent' });
  loginBtn.style.width = '100%';

  const body = el('div', {},
    el('p', { class: 'exp-hint', style: { margin: '0 0 16px' } },
      `Sign in with your ${t.name} email and password. Your password is sent once to fetch an `
      + 'access token and is never stored — only the token is kept on this device.'),
    el('div', { class: 'field' }, el('label', null, 'Email'), email),
    el('div', { class: 'field' }, el('label', null, 'Password'), pass),
    errLine,
    loginBtn,
  );
  const close = modal({ title: `Sign in to ${t.name}`, body });

  let busy = false;
  async function submit() {
    if (busy) return;
    errLine.textContent = '';
    if (!email.value.trim() || !pass.value) { errLine.textContent = 'Enter your email and password.'; return; }
    busy = true;
    loginBtn.disabled = email.disabled = pass.disabled = true;
    loginBtn.replaceChildren(spinner(), el('span', null, 'Signing in…'));
    try {
      await tracking.connect(t.slug, { username: email.value.trim(), password: pass.value });
      close();
      toast(`${t.name} connected`);
      refresh();
    } catch (e) {
      errLine.textContent = (e && e.message) || `Couldn't sign in to ${t.name}. Try again.`;
      busy = false;
      loginBtn.disabled = email.disabled = pass.disabled = false;
      loginBtn.replaceChildren(el('span', null, 'Sign in'));
    }
  }
  loginBtn.addEventListener('click', submit);
  email.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pass.focus(); } });
  pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  setTimeout(() => { try { email.focus(); } catch { /* ignore */ } }, 60);
}
