// screens/settings-sections.js — the Settings sections a host may supply itself:
// Downloads, Cloud Sync, Tracking, Backup & Data, Advanced and About. The desktop
// replaces this module with its own (native accounts, portable backups and
// runtime controls); settings.js names and orders the sections either way.
import { el, toast, btn, confirmDialog, icon, segmented, stepper, m3Switch, modal, spinner } from '../core/ui.js';
import library from '../core/library.js';
import { downloads } from '../core/downloads.js';
import sync from '../core/sync.js';
import tracking from '../core/tracking.js';
import { settingRow } from './settings-ui.js';

// Each section's sub-line on the Settings hub and the function that builds its page.
export const sections = {
  downloads: { sub: 'Format, concurrency and offline storage', build: buildDownloads },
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
  const delAll = btn('Delete all', { variant: 'ghost', class: 'btn-sm btn-danger', icon: 'trash', onClick: async () => { if (!(await confirmDialog('Delete every download, including offline files?'))) return; const r = await downloads.clearAll(); toast(r.removed ? `Deleted ${r.removed}` : 'Nothing to delete'); refresh(); } });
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
    'Web-only format (.json) — NOT compatible with backups from the other Nyora apps. ',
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
  section.append(settingRow('Clear history', 'Favourites kept.', btn('Clear', { variant: 'ghost', onClick: async () => { if (await confirmDialog('Clear history?')) { library.clearHistory(); toast('Cleared'); } } })));
  section.append(settingRow('Erase everything', 'Permanent.', btn('Erase', { variant: 'ghost', class: 'btn-danger', onClick: async () => { if (await confirmDialog('Erase all?')) { library.clearAll(); toast('Erased'); } } })));
  return section;
}

function buildSync() {
  const section = el('section', { class: 'settings-section' });

  const statusText = el('span', { class: 'hint' }, 'Checking...');
  const actions = el('div', { class: 'col', style: { gap: '10px', width: '100%' } });
  section.append(settingRow('Status', 'Your Nyora account keeps favourites, history and bookmarks in sync across all your devices — Android, iOS, desktop, terminal and the web.', statusText));
  section.append(actions);

  const authAndSync = async (register) => {
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (!email || !password) { toast('Enter your email and password'); return; }
    await runSync(register ? 'Creating account...' : 'Signing in...', async () => {
      // Create Account → migrate this device's (guest) library up to the new
      // cloud account. Sign In → fetch the account's library down from the cloud.
      if (register) await sync.registerAndMigrate(email, password);
      else await sync.signInAndFetch(email, password);
    }, register ? 'Library migrated to your account' : 'Cloud library ready', paint, true);
  };

  const emailInput = el('input', {
    class: 'input', type: 'email', autocomplete: 'email',
    placeholder: 'Email', style: { width: '100%' },
  });
  const passwordInput = el('input', {
    class: 'input', type: 'password', autocomplete: 'current-password',
    placeholder: 'Password', style: { width: '100%' },
  });
  passwordInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') authAndSync(false); });

  const paint = () => {
    const st = sync.status();
    statusText.textContent = !st.isConfigured
      ? 'Not configured'
      : st.isAuthenticated
        ? `Signed in${st.email ? ` (${st.email})` : ` (${st.userId.slice(0, 8)})`}`
        : 'Signed out';
    actions.replaceChildren();
    if (st.isAuthenticated) {
      actions.append(el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '10px' } },
        btn('Sync Now', { icon: 'refresh', onClick: () => runSync('Syncing...', () => sync.syncNow(), 'Cloud sync complete', paint) }),
        btn('Restore', { icon: 'download', variant: 'ghost', onClick: () => runSync('Restoring...', () => sync.restoreFromCloud(), 'Cloud library restored', paint, true) }),
        btn('Sign Out', { variant: 'ghost', onClick: () => { sync.signOut(); paint(); toast('Signed out'); } }),
      ));
    } else {
      emailInput.value = '';
      passwordInput.value = '';
      actions.append(
        el('div', { class: 'field', style: { margin: 0 } }, emailInput),
        el('div', { class: 'field', style: { margin: 0 } }, passwordInput),
        el('div', { class: 'row', style: { flexWrap: 'wrap', gap: '10px' } },
          btn('Sign In', { onClick: () => authAndSync(false) }),
          btn('Create Account', { variant: 'ghost', onClick: () => authAndSync(true) }),
        ),
      );
    }
  };

  paint();
  return section;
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
      persistState.textContent = (await navigator.storage.persisted()) ? 'Protected from eviction' : 'Best-effort (may be evicted)';
    } catch { persistState.textContent = 'Unavailable'; }
  })();
  section.append(settingRow('Storage used', usage, null));
  section.append(settingRow('Storage protection', persistState,
    btn('Request', {
      variant: 'ghost',
      onClick: async () => {
        try {
          const ok = await navigator.storage.persist();
          persistState.textContent = ok ? 'Protected from eviction' : 'Best-effort (may be evicted)';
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
        if (!(await confirmDialog('Reset all settings to defaults?'))) return;
        try { localStorage.removeItem('nyora.prefs'); location.reload(); } catch { toast('Could not reset'); }
      },
    })));
  return section;
}

function buildAbout() {
  const section = el('section', { class: 'settings-section about-section', style: { borderBottom: 'none', textAlign: 'center', padding: '48px 0' } });

  const iconLink = (iconName, url, title) => el('a', {
    href: url, target: '_blank', rel: 'noopener', title, 'aria-label': title,
    class: 'social-link' + (iconName === 'discord' ? ' social-link-discord' : ''),
    style: {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: '42px', height: '42px', borderRadius: 'var(--radius)',
      background: 'var(--surface2)', color: 'var(--text-dim)',
      transition: 'all 0.2s var(--ease)',
      margin: '0 8px',
    }
  }, icon(iconName));

  const textLink = (label, url) => el('a', {
    href: url, target: '_blank', rel: 'noopener',
    style: { color: 'var(--accent)', fontSize: '13px', textDecoration: 'none', fontWeight: '600' },
  }, label);

  const credits = el('div', { class: 'credits' },
    el('div', { style: { fontWeight: '800', fontSize: '18px', letterSpacing: '0.08em', marginBottom: '6px', color: 'var(--text)' } }, 'NYORA WEB 2.0'),
    el('div', { style: { color: 'var(--text-faint)', fontSize: '13px', marginBottom: '4px' } }, 'A free, open-source manga reader for the browser.'),
    el('div', { style: { color: 'var(--text-faint)', fontSize: '12px', marginBottom: '24px' } }, 'Released under the Apache 2.0 License.'),
    el('div', { class: 'row', style: { justifyContent: 'center' } },
      iconLink('discord', 'https://discord.gg/3ZBHA8RtbR', 'Join the Nyora Discord'),
      iconLink('github', 'https://github.com/Nyora-Manga/nyora-web', 'Source code on GitHub'),
      iconLink('globe', 'https://nyora.xyz', 'Website'),
    ),
    el('div', { style: { marginTop: '18px', display: 'flex', justifyContent: 'center', gap: '20px', flexWrap: 'wrap' } },
      textLink('Join Discord ↗', 'https://discord.gg/3ZBHA8RtbR'),
      textLink('Source code ↗', 'https://github.com/Nyora-Manga/nyora-web'),
      textLink('Report an issue ↗', 'https://github.com/Nyora-Manga/nyora-web/issues'),
      textLink('License ↗', 'https://github.com/Nyora-Manga/nyora-web/blob/main/LICENSE'),
    ),
    el('div', {
      style: { color: 'var(--text-faint)', fontSize: '12px', marginTop: '20px', maxWidth: '420px', marginLeft: 'auto', marginRight: 'auto', lineHeight: '1.5' },
    }, 'Nyora — your manga library, everywhere. Available on Android, Windows, macOS, Linux, iOS and the web.')
  );

  section.append(credits);
  return section;
}

// ── Tracking ─────────────────────────────────────────────────────────────────

function buildTracking() {
  const section = el('section', { class: 'settings-section' });
  const rerender = () => section.replaceWith(buildTracking());
  section.append(el('p', { class: 'exp-hint' },
    'Connect any of these services — you can enable several at once, and each linked '
    + 'manga scrobbles to all of them once per chapter as you read. Use the toggle to '
    + 'pause a service without signing out; link/change status per manga from a title’s '
    + 'Tracking button. Tokens are stored on this device.'));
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
  const loginBtn = btn('Log in', { variant: 'accent' });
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
      errLine.textContent = (e && e.message) || 'Login failed — check your email and password.';
      busy = false;
      loginBtn.disabled = email.disabled = pass.disabled = false;
      loginBtn.replaceChildren(el('span', null, 'Log in'));
    }
  }
  loginBtn.addEventListener('click', submit);
  email.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pass.focus(); } });
  pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  setTimeout(() => { try { email.focus(); } catch { /* ignore */ } }, 60);
}
