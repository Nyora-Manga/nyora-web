// core/sync.js — browser sync for Nyora Web against the self-hosted sync server.
//
// Auth is a standard OAuth2 password flow (email + password) against the FastAPI
// sync backend at NYORA_SYNC_URL: POST /auth/register creates the account, POST
// /auth/token (grant_type=password | refresh_token) mints JWTs. Access tokens
// live ~1h and are auto-refreshed on a 401 from the sync endpoint. All library
// data moves through POST /functions/v1/nyora-sync with a Bearer access token
// (no apikey/anon header). Google sign-in has been removed.

import { sourceId, sourceId as sourceIdValid, requireSourceId } from './source-identity.js';
import { api } from './api.js';
import library, { wireBookmarkId } from './library.js';
import { sourcePrefRows, applySourcePrefRows } from './parser-runtime.js';
import { syncRow, supersedes } from './sync-schema.js';

export const SYNC_CONFIG = {
  syncUrl: String(globalThis.NYORA_SYNC_URL || 'https://sync.nyora.xyz').replace(/\/+$/, ''),
};

const SESSION_KEY = 'nyora.sync.session.v1';
const INITIAL_SYNC = '1970-01-01T00:00:00Z';

// The pull cutoff is a SERVER-side filter (`updated_at >= since`) but it used to
// be stamped from the browser's clock, which is not the same clock. A device
// running even a few minutes fast would record a cutoff in the server's future,
// and every row written in that window was skipped — permanently, because the
// cutoff only ever moves forward. Two defences:
//
//   • every response carries a `Date` header, so the offset between the two
//     clocks is measurable; timestamps we store are stamped in SERVER time.
//   • the stored cutoff is then rewound by PULL_OVERLAP_MS, which also covers
//     the race where another device writes a row between our select and our
//     stamp. Re-pulling a few minutes of rows is free — the merge is idempotent.
const PULL_OVERLAP_MS = 5 * 60_000;
// Delta pushes upload only what changed, so a stale or lost server-side row
// would never be re-sent. A full push at least this often repairs that.
const FULL_PUSH_EVERY_MS = 24 * 60 * 60_000;
// The mirror of it, and the reason an incremental pull can never strand a
// device: the cutoff is only ever advanced, so ANY way it ends up too far
// forward — a server or proxy reporting a wrong `Date`, a clock that jumped
// mid-sync, a bug — would silently stop this device seeing new rows, for good.
// Ignoring it once a day and asking for everything costs one full pull and
// makes that unrecoverable state self-healing.
const FULL_PULL_EVERY_MS = 24 * 60 * 60_000;

let serverClockOffsetMs = 0;
function noteServerClock(res) {
  try {
    const stamp = Date.parse(res.headers.get('date') || '');
    if (Number.isFinite(stamp)) {
      serverClockOffsetMs = stamp - Date.now();
      // Deletions are stamped on the server's clock (core/library.js).
      library.setServerClockOffset(serverClockOffsetMs);
    }
  } catch { /* header unreadable — keep the last offset */ }
}
// A local instant expressed on the server's clock. Which clock a cutoff belongs
// to depends on whose rows it filters: the PULL cutoff is compared against
// server-stamped `updated_at`, so it is translated; the PUSH cutoff is compared
// against rows this device stamped from its own clock, so it must NOT be.
function toServerMs(localMs) { return localMs + serverClockOffsetMs; }
function cutoffIso(atMs) { return new Date(Math.max(0, atMs - PULL_OVERLAP_MS)).toISOString(); }

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

// NOTE: this is an explicit allow-list, not a spread — a field that is not
// named here does not survive a save. Add new session state to it.
function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify({
    access_token: session.access_token || '',
    refresh_token: session.refresh_token || '',
    user_id: session.user_id || parseJwtSub(session.access_token || ''),
    email: session.email || '',
    last_sync_timestamp: session.last_sync_timestamp || INITIAL_SYNC,
    last_push_timestamp: session.last_push_timestamp || '',
    last_full_push_at: session.last_full_push_at || '',
    last_full_pull_at: session.last_full_pull_at || '',
  }));
}

function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function parseJwtSub(token) {
  try {
    const payload = token.split('.')[1] || '';
    const padded = payload + '='.repeat((4 - payload.length % 4) % 4);
    const json = JSON.parse(atob(padded.replace(/-/g, '+').replace(/_/g, '/')));
    return json.sub || '';
  } catch {
    return '';
  }
}

export function status() {
  const session = loadSession();
  return {
    isConfigured: !!SYNC_CONFIG.syncUrl,
    isAuthenticated: !!(session.access_token && (session.user_id || parseJwtSub(session.access_token))),
    userId: session.user_id || parseJwtSub(session.access_token || ''),
    email: session.email || '',
    lastSyncTimestamp: session.last_sync_timestamp || INITIAL_SYNC,
  };
}

export function hasLocalData() {
  const data = library.exportData();
  return !!(
    Object.keys(data.favourites || {}).length ||
    Object.keys(data.history || {}).length ||
    (data.bookmarks || []).length ||
    Object.keys(data.categories || {}).length ||
    Object.keys(data.prefs || {}).length
  );
}

export async function register(email, password) {
  const res = await fetch(`${SYNC_CONFIG.syncUrl}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: String(email || '').trim(), password: password || '' }),
  });
  const data = await parseJson(res);
  if (!res.ok) throw new Error(authError(data, res.status));
  // The server returns the created user; a token still has to be minted.
  return signIn(email, password);
}

export async function signIn(email, password) {
  const cleanEmail = String(email || '').trim();
  const token = await authToken({
    grant_type: 'password',
    username: cleanEmail,
    password: password || '',
  });
  saveSession({
    ...token,
    email: cleanEmail,
    user_id: token.user_id || parseJwtSub(token.access_token || ''),
    last_sync_timestamp: loadSession().last_sync_timestamp || INITIAL_SYNC,
  });
  return status();
}

export function signOut() {
  clearSession();
}

// --- account lifecycle (explicit guest → cloud semantics) ---------------
//
// Guests accumulate their library + preferences locally (per-visitor
// localStorage). Two ways to bind that to the cloud:
//
//   registerAndMigrate — CREATE a new account and MIGRATE this device's local
//     (guest) data UP into it. A fresh account is empty in the cloud, so the
//     push is a straight migration and the pull is a no-op.
//
//   signInAndFetch — sign into an EXISTING account and FETCH its library DOWN.
//     If the device also has local guest data, merge it up first (syncNow) so
//     nothing is lost; otherwise pull a clean copy from the cloud.
//
// Both are best-effort on the sync step: the auth itself must succeed, but a
// transient sync failure never blocks the user from getting in.

export async function registerAndMigrate(email, password) {
  const st = await register(email, password); // creates the account + signs in
  try { await syncNow(); } catch { /* account exists; migration is best-effort */ }
  return st && st.isAuthenticated ? status() : st;
}

export async function signInAndFetch(email, password) {
  const st = await signIn(email, password);
  try {
    if (hasLocalData()) await syncNow();      // merge local (guest) data up, then pull
    else await restoreFromCloud();            // clean fetch/replace from the cloud
  } catch { /* best-effort — proceed regardless */ }
  return st && st.isAuthenticated ? status() : st;
}

export async function syncNow() {
  const session = await ensureSession();
  const fullPull = isFullPullDue(session);
  const cutoff = fullPull ? INITIAL_SYNC : (session.last_sync_timestamp || INITIAL_SYNC);
  await pushAll(session);
  // Mark the instant the pull begins, but translate it AFTERWARDS: the offset
  // is only known once a request has come back, and a sync whose push had
  // nothing to send has made no requests yet at this point.
  const pullStartedAt = Date.now();
  const merged = await pullAll(session, cutoff);
  session.last_sync_timestamp = cutoffIso(toServerMs(pullStartedAt));
  if (fullPull) session.last_full_pull_at = new Date(pullStartedAt).toISOString();
  saveSession(session);
  return merged;
}

export async function restoreFromCloud() {
  const session = await ensureSession();
  const pullStartedAt = Date.now();
  const merged = await pullAll(session, INITIAL_SYNC);
  session.last_sync_timestamp = cutoffIso(toServerMs(pullStartedAt));
  session.last_full_pull_at = new Date(pullStartedAt).toISOString();
  saveSession(session);
  return merged;
}

function isFullPullDue(session) {
  const last = Date.parse(session.last_full_pull_at || '');
  if (!Number.isFinite(last)) return true;          // never done one from here
  const age = Date.now() - last;
  // A negative age means the local clock moved backwards since the last full
  // pull; treat that as due rather than waiting out a bogus interval.
  return age < 0 || age >= FULL_PULL_EVERY_MS;
}

async function ensureSession() {
  await api.prepareSourceMigration();
  const session = loadSession();
  if (!session.access_token) throw new Error('Sign in first.');
  // Access tokens live ~1h. Rather than proactively refreshing (and burning
  // refresh tokens) on every sync, the edge() wrapper below transparently
  // refreshes and retries once on a 401.
  return session;
}

// POST /auth/token — OAuth2 form flow (grant_type=password | refresh_token).
async function authToken(fields) {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== null && v !== undefined) form.set(k, String(v));
  }
  const res = await fetch(`${SYNC_CONFIG.syncUrl}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  noteServerClock(res);
  const data = await parseJson(res);
  if (!res.ok || !data.access_token) {
    const error = new Error(authError(data, res.status));
    error.statusCode = res.status;   // lets refreshSession tell "no" from "couldn't ask"
    throw error;
  }
  return data;
}

// Refresh the access token in-place (mutates + persists the passed session so
// later edge() calls in the same push/pull batch reuse the fresh token).
async function refreshSession(session) {
  if (!session.refresh_token) return { session: null, rejected: true };
  try {
    const token = await authToken({
      grant_type: 'refresh_token',
      refresh_token: session.refresh_token,
    });
    session.access_token = token.access_token || session.access_token;
    session.refresh_token = token.refresh_token || session.refresh_token;
    session.user_id = token.user_id || parseJwtSub(session.access_token) || session.user_id;
    saveSession(session);
    return { session, rejected: false };
  } catch (error) {
    // Only a definitive "this refresh token is no good" may cost the user their
    // session. Being offline, or catching the auth server mid-restart, must
    // not: an access token expires in about an hour, so anyone returning after
    // a day always arrives needing a refresh, and treating a failed request as
    // a rejected credential signed people out for nothing more than bad Wi-Fi.
    return { session: null, rejected: isAuthRejection(error) };
  }
}

// authToken() throws with the HTTP status attached (see below). 400/401/403 are
// the server judging the credential; anything else — a network failure, a 5xx,
// a timeout — leaves the question unanswered, so we keep what we have.
function isAuthRejection(error) {
  const code = error && error.statusCode;
  return code === 400 || code === 401 || code === 403;
}

// Turn FastAPI / OAuth2 error payloads into a readable message.
function authError(data, statusCode) {
  const detail = data && data.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((e) => (e && e.msg) || String(e)).join(', ');
  }
  return (data && (data.error_description || data.error || data.message)) || `Auth failed ${statusCode}`;
}

async function edge(session, body, retried) {
  const res = await fetch(`${SYNC_CONFIG.syncUrl}/functions/v1/nyora-sync`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body || {}),
  });
  noteServerClock(res);
  if (res.status === 401 && !retried) {
    const { session: refreshed, rejected } = await refreshSession(session);
    if (refreshed) return edge(refreshed, body, true);
    // Sign the user out only when the server actually refused the refresh
    // token. A transient failure keeps the session so the next sync — or the
    // next launch — can try again instead of demanding a fresh sign-in.
    if (rejected) {
      clearSession();
      throw new Error('Session expired. Please sign in again.');
    }
    throw new Error('Could not reach the sync service — still signed in, will retry.');
  }
  const data = await parseJson(res);
  if (!res.ok || data.error) {
    throw new Error((data && (data.error || data.detail)) || `Sync failed ${res.status}`);
  }
  return data;
}

async function parseJson(res) {
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

async function upsert(session, table, rows) {
  if (!rows || !rows.length) return;
  // Every row goes out in the generated contract's shape (nyora-engine sync gen): only server
  // columns, each missing one at the server's own default. user_id is set by the server.
  await edge(session, { action: 'upsert', table, rows: rows.map((row) => syncRow(table, row)) });
}

async function select(session, table, since) {
  const data = await edge(session, { action: 'select', table, since });
  return Array.isArray(data.data) ? data.data : [];
}

async function pushAll(session) {
  const uid = session.user_id || parseJwtSub(session.access_token);
  const now = new Date().toISOString();
  const snapshot = library.exportData();
  const rows = toRemoteRows(snapshot, uid, now);

  // Only send what changed. This used to upload the ENTIRE library on every
  // sync — and auto-sync fires on a 60s timer, on tab focus, and on every
  // chapter opened, so a few hundred favourites meant re-uploading the whole
  // collection every minute of a reading session. Rows already carry the
  // timestamp of the thing they describe, so the previous push's cutoff is all
  // the filter needs. A periodic full push repairs anything lost server-side.
  // (prefs and manga_category are stamped with `now` because the local model
  // keeps no change time for them, so those two always go — they are small
  // next to manga rows, which carry titles, covers and descriptions.)
  const pushedAt = Date.now();   // local clock: these rows were stamped by it
  const full = isFullPushDue(session);
  const sinceMs = full ? 0 : ms(session.last_push_timestamp || INITIAL_SYNC);
  const changed = (list) => (sinceMs ? (list || []).filter((r) => ms(r.updated_at) >= sinceMs) : (list || []));

  // Deletions go as ordinary rows with deleted_at set. They are not filtered
  // by the cutoff: every one not yet acknowledged goes (all of them on a full
  // push), and each is acknowledged only once its table's upsert succeeded.
  const dead = tombstoneRows(snapshot, uid, full);
  const parents = new Set(changed(rows.manga).map((r) => r.id));
  await upsert(session, 'nyora_manga', [
    ...changed(rows.manga),
    ...dead.manga.filter((r) => !parents.has(r.id)),
  ]);
  const send = async (table, live, bucket) => {
    const gone = dead[bucket] || [];
    await upsert(session, table, [...live, ...gone.map((t) => t.row)]);
    if (gone.length || (bucket === 'favourites' && dead.drops.length)) {
      library.ackTombstones(gone.map((t) => t.ack), bucket === 'favourites' ? dead.drops : []);
    }
  };
  await send('nyora_category', changed(rows.categories), 'categories');
  await send('nyora_favourite', changed(rows.favourites), 'favourites');
  await send('nyora_history', changed(rows.history), 'history');
  await send('nyora_bookmark', changed(rows.bookmarks), 'bookmarks');
  await upsert(session, 'nyora_manga_prefs', changed(rows.prefs));
  await send('nyora_manga_category', changed(rows.mangaCategories), 'mangaCategories');
  await upsert(session, 'nyora_update', changed(rows.updates));
  await upsert(session, 'nyora_source_prefs', sourcePrefRows(uid));

  // Advanced only now, with every table through. A push that threw partway
  // leaves the old cutoff in place so the next attempt resends the lot. The
  // same overlap rewind applies here, so a local edit made while the push was
  // in flight is included in the next one rather than waiting to change again.
  session.last_push_timestamp = cutoffIso(pushedAt);
  if (full) session.last_full_push_at = new Date(pushedAt).toISOString();
}

function isFullPushDue(session) {
  if (!session.last_push_timestamp) return true;      // never pushed from here
  const last = Date.parse(session.last_full_push_at || '');
  if (!Number.isFinite(last)) return true;
  return (Date.now() - last) >= FULL_PUSH_EVERY_MS;   // both ends are local time
}

async function pullAll(session, since) {
  const mangaRows = await select(session, 'nyora_manga', since);
  const categoryRows = await select(session, 'nyora_category', since);
  const favouriteRows = await select(session, 'nyora_favourite', since);
  const historyRows = await select(session, 'nyora_history', since);
  const bookmarkRows = await select(session, 'nyora_bookmark', since);
  const mangaCategoryRows = await select(session, 'nyora_manga_category', since);
  const prefRows = await select(session, 'nyora_manga_prefs', since);
  const updateRows = await select(session, 'nyora_update', since);

  const merged = fromRemoteRows({
    mangaRows, categoryRows, favouriteRows, historyRows,
    bookmarkRows, mangaCategoryRows, prefRows, updateRows,
  }, library.exportData(), session.user_id || parseJwtSub(session.access_token));
  library.importData(merged);
  // Collapse any duplicate-title categories that arrived from legacy per-device seeds.
  try { library.dedupeCategories(); } catch { /* ignore */ }

  // The user's installed/pinned sources follow their account too.
  const sourcePrefsPulled = await select(session, 'nyora_source_prefs', since);
  if (applySourcePrefRows(sourcePrefsPulled)) {
    try { window.dispatchEvent(new CustomEvent('nyora:sources-synced')); } catch { /* no DOM */ }
  }
  return merged;
}

function toRemoteRows(data, uid, nowIso) {
  const tombs = data.tombstones || {};
  // A live item and its own tombstone should never coexist (re-adding clears
  // it), but if an import put both here, only the newer one may speak.
  const shadowed = (bucket, key, stamp) => {
    const t = ownTombstone(tombs, bucket, key, uid);
    return !!t && (Number(t.deletedAt) || 0) >= (Number(stamp) || 0);
  };
  const manga = new Map();
  const addManga = (m, sourceId, updatedAt, forcedId) => {
    const row = mangaRow(m, uid, updatedAt || nowIso, sourceId, forcedId);
    if (row && !manga.has(row.id)) manga.set(row.id, row);
    return row && row.id;
  };

  const favourites = [];
  for (const [mangaId, rec] of Object.entries(data.favourites || {})) {
    if (shadowed('favourites', mangaId, rec.addedAt)) continue;
    if (!addManga(rec.manga, sourceIdFromManga(rec.manga), iso(rec.addedAt), mangaId)) continue;
    favourites.push({
      user_id: uid,
      manga_id: String(mangaId),
      sort_key: 0,
      updated_at: iso(rec.addedAt || Date.now()),
      deleted_at: null,
    });
  }

  const history = [];
  for (const [mangaId, h] of Object.entries(data.history || {})) {
    if (shadowed('history', mangaId, h.updatedAt)) continue;
    if (!addManga(h.manga, h.sourceId, iso(h.updatedAt), mangaId)) continue;
    history.push({
      user_id: uid,
      manga_id: String(mangaId),
      source_id: requireSourceId(h.sourceId || openableSourceId(h.manga)),
      chapter_id: String(h.chapterId || h.chapterUrl || ''),
      chapter_title: h.chapterTitle || '',
      page: Number(h.page) || 0,
      scroll: 0,
      percent: Number(h.percent) || 0,
      chapters_count: Number(h.total) || 0,
      updated_at: iso(h.updatedAt || Date.now()),
      deleted_at: null,
    });
  }

  const bookmarks = [];
  for (const b of data.bookmarks || []) {
    const stamp = bookmarkStampOf(b);
    if (shadowed('bookmarks', wireBookmarkId(b), stamp)) continue;
    if (!addManga(b.manga, b.sourceId, iso(b.createdAt), b.mangaId)) continue;
    bookmarks.push({
      user_id: uid,
      id: wireBookmarkId(b),
      manga_id: String(b.mangaId || ''),
      chapter_id: String(b.chapterId || b.chapterUrl || ''),
      chapter_title: b.chapterTitle || '',
      page: Number(b.page) || 0,
      scroll: 0,
      note: b.note || '',
      image_url: '',
      percent: 0,
      created_at: iso(b.createdAt || Date.now()),
      updated_at: iso(stamp || Date.now()),
      deleted_at: null,
    });
  }

  // Live categories only; deleted ones travel as tombstones (tombstoneRows).
  const categories = [];
  Object.values(data.categories || {}).forEach((c, index) => {
    if (c.deletedAt) return;
    categories.push({
      user_id: uid,
      id: String(c.id),
      title: c.title || '',
      sort_key: index,
      updated_at: iso(c.updatedAt || c.createdAt || Date.now()),
      deleted_at: null,
    });
  });

  const mangaCategories = [];
  for (const [categoryId, members] of Object.entries(data.categoryMembers || {})) {
    for (const mangaId of Object.keys(members || {})) {
      if (!members[mangaId] || !manga.has(String(mangaId))) continue;
      // The link's own change time. A legacy link (`true`) has none, so it goes
      // as the oldest possible write: it can create a row the server lacks
      // (a full push) but never override a removal made elsewhere.
      const stamp = memberStampOf(members[mangaId]);
      if (shadowed('mangaCategories', `${categoryId}|${mangaId}`, stamp)) continue;
      mangaCategories.push({
        user_id: uid,
        manga_id: String(mangaId),
        category_id: String(categoryId),
        updated_at: stamp ? iso(stamp) : LEGACY_LINK_ISO,
        deleted_at: null,
      });
    }
  }

  const prefs = Object.entries(data.prefs || {}).filter(([id]) => manga.has(String(id))).map(([mangaId, p]) => ({
    user_id: uid,
    manga_id: String(mangaId),
    reader_mode: p.mode || p.reader_mode || '',
    brightness: Number(p.brightness) || 0,
    contrast: Number(p.contrast) || 1,
    saturation: Number(p.saturation) || 1,
    hue: Number(p.hue) || 0,
    palette: p.palette || '',
    updated_at: nowIso,
  }));

  const updates = Object.entries(data.snapshots || {}).filter(([id, s]) => manga.has(String(id)) && sourceId(s.sourceId)).map(([mangaId, s]) => ({
    user_id: uid,
    manga_id: String(mangaId),
    source_id: requireSourceId(s.sourceId),
    last_chapter_count: Number(s.chapterCount) || 0,
    new_chapters_count: Number(s.newChapters) || 0,
    latest_chapter_title: s.latestChapterTitle || '',
    last_synced_at: iso(s.lastSyncedAt || Date.now()),
    updated_at: iso(s.lastSyncedAt || Date.now()),
  }));

  return {
    manga: Array.from(manga.values()),
    favourites, history, bookmarks, categories, mangaCategories, prefs, updates,
  };
}

// Rows for this account's deletions that the server has not acknowledged (or
// all of them on a full push), with the ack each one earns once its table's
// upsert succeeds. A tombstone recorded under another account is dropped, never
// sent. One whose manga cannot be described as a nyora_manga row is dropped too:
// the live row could never have been pushed either, so the server has nothing
// to delete. Each carries its parent nyora_manga row stamped at the epoch, so it
// can satisfy a reference without ever overwriting the stored manga.
function tombstoneRows(data, uid, full) {
  const tombs = data.tombstones || {};
  const out = { manga: [], categories: [], favourites: [], history: [], bookmarks: [], mangaCategories: [], drops: [] };
  const seen = new Set();
  const parent = (m, sid, id) => {
    const row = m ? mangaRow(m, uid, INITIAL_SYNC_ISO, sid, id) : null;
    if (row && !seen.has(row.id)) { seen.add(row.id); out.manga.push(row); }
    return !!row;
  };
  const pending = (rec) => rec && rec.deletedAt && (full || !rec.pushedAt);
  const add = (bucket, key, rec, ok, row) => {
    const ack = { bucket, key, deletedAt: rec.deletedAt };
    if (!ok) {
      // Re-sent on a full push but no longer describable: leave it to the GC.
      if (!rec.pushedAt) out.drops.push(ack);
      return;
    }
    const at = iso(rec.deletedAt);
    out[bucket].push({ ack, row: { user_id: uid, ...row, updated_at: at, deleted_at: at } });
  };
  for (const [bucket, entries] of Object.entries(tombs)) {
    for (const [key, rec] of Object.entries(entries || {})) {
      if (!pending(rec)) continue;
      if (String(rec.uid || '') !== String(uid || '')) {
        out.drops.push({ bucket, key, deletedAt: rec.deletedAt });
        continue;
      }
      const m = rec.manga;
      if (bucket === 'favourites') {
        add(bucket, key, rec, parent(m, sourceIdFromManga(m), key), { manga_id: key, sort_key: 0 });
      } else if (bucket === 'history') {
        const sid = sourceId(rec.sourceId) || openableSourceId(m);
        add(bucket, key, rec, !!sid && parent(m, sid, key), { manga_id: key, source_id: sid });
      } else if (bucket === 'bookmarks') {
        add(bucket, key, rec, parent(m, rec.sourceId || sourceIdFromManga(rec.manga), rec.mangaId), {
          id: key,
          manga_id: String(rec.mangaId || ''),
          chapter_id: String(rec.chapterId || ''),
          page: Number(rec.page) || 0,
        });
      } else if (bucket === 'mangaCategories') {
        add(bucket, key, rec, parent(m, sourceIdFromManga(rec.manga), rec.mangaId), {
          manga_id: String(rec.mangaId || ''),
          category_id: String(rec.categoryId || ''),
        });
      }
    }
  }
  // Categories keep their soft-delete on the record; only those deleted under
  // this account are sent (a deletion with no account is local-only).
  Object.values(data.categories || {}).forEach((c, index) => {
    if (!c || !c.deletedAt || !c.deletedFor || String(c.deletedFor) !== String(uid || '')) return;
    if (!full && c.deletePushedAt) return;
    add('categories', String(c.id), c, true, { id: String(c.id), title: c.title || '', sort_key: index });
  });
  return out;
}

function cleanSourceId(raw) {
  return sourceId(raw);
}

// ---- pull-side last-write-wins ------------------------------------------
//
// The server keeps, per row, the write with the greatest updated_at. A pulled
// row is applied over local state only when it is strictly newer than this
// library's last change to that item — its live stamp or its tombstone,
// whichever is later — compared, as the helper does, on max(updated_at,
// deleted_at). So a stale remote delete cannot remove a newer local item, and a
// stale remote live row cannot resurrect a newer local delete.
function stampMs(value) {
  if (value == null || value === '' || value === true) return 0;
  const n = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function rowStamp(row) {
  return Math.max(stampMs(row.updated_at), stampMs(row.deleted_at));
}

function remoteWins(row, localMs) {
  const remote = rowStamp(row);
  if (!remote) return false;
  return supersedes(
    { updated_at: new Date(remote).toISOString() },
    { updated_at: localMs > 0 ? new Date(localMs).toISOString() : '' },
  );
}

// Only the signed-in account's own tombstones speak for it: one left by another
// account on this device must not hide this account's rows.
function ownTombstone(tombs, bucket, key, uid) {
  const t = tombs[bucket] && tombs[bucket][key];
  return t && String(t.uid || '') === String(uid || '') ? t : null;
}

function fromRemoteRows(rows, baseData, uid) {
  const data = baseData || emptyLibraryData();
  const mangaById = new Map();
  for (const bucket of [data.favourites, data.history]) {
    for (const [id, rec] of Object.entries(bucket || {})) {
      if (sourceId(rec.manga?.source)) mangaById.set(id, rec.manga);
    }
  }
  for (const rec of data.bookmarks || []) {
    if (sourceId(rec.manga?.source) && rec.mangaId != null) mangaById.set(String(rec.mangaId), rec.manga);
  }
  for (const row of rows.mangaRows || []) {
    const m = mangaFromRow(row);
    if (sourceId(m.source)) mangaById.set(m.id, m);
  }

  const tombs = data.tombstones = data.tombstones || {};
  for (const bucket of ['favourites', 'history', 'bookmarks', 'mangaCategories']) {
    if (!tombs[bucket] || typeof tombs[bucket] !== 'object') tombs[bucket] = {};
  }
  data.categories = data.categories || {};
  data.categoryMembers = data.categoryMembers || {};
  data.favourites = data.favourites || {};
  data.history = data.history || {};
  data.bookmarks = data.bookmarks || [];
  const pulledAt = Date.now();
  const tombMs = (bucket, key) => {
    const t = ownTombstone(tombs, bucket, key, uid);
    return t ? stampMs(Number(t.deletedAt)) : 0;
  };
  const hasTomb = (bucket, key) => !!ownTombstone(tombs, bucket, key, uid);
  // A remote deletion applied here is kept as an already-acknowledged
  // tombstone: a later re-add on this device must be stamped after it (see
  // liveStamp in core/library.js), even when this clock runs behind the one
  // that stamped the deletion, or the server would ignore the re-add and the
  // next pull would delete it again.
  const remember = (bucket, key, row, fields) => {
    if (!uid) return;
    tombs[bucket][key] = { ...fields, deletedAt: rowStamp(row), uid: String(uid), pushedAt: pulledAt };
  };

  for (const row of rows.categoryRows || []) {
    const id = String(row.id);
    const existing = data.categories[id];
    const localMs = existing
      ? Math.max(stampMs(Number(existing.updatedAt)), stampMs(Number(existing.createdAt)), stampMs(Number(existing.deletedAt)))
      : 0;
    if (row.deleted_at) {
      // Nothing to delete, or already deleted here: leave it.
      if (!existing || existing.deletedAt || !remoteWins(row, localMs)) continue;
      // Soft-delete as before (members left in place). The server already
      // holds this deletion, so it counts as acknowledged and may be collected.
      existing.deletedAt = rowStamp(row);
      existing.deletedFor = '';
      existing.deletePushedAt = pulledAt;
    } else {
      if (existing && !remoteWins(row, localMs)) continue;
      data.categories[id] = {
        id,
        title: row.title || '',
        createdAt: ms(row.updated_at),
      };
      if (!data.categoryMembers[id]) data.categoryMembers[id] = {};
    }
  }

  for (const row of rows.favouriteRows || []) {
    const id = String(row.manga_id);
    const local = data.favourites[id];
    const localMs = Math.max(local ? stampMs(Number(local.addedAt)) : 0, tombMs('favourites', id));
    if (row.deleted_at) {
      if (local && remoteWins(row, localMs)) {
        delete data.favourites[id];
        remember('favourites', id, row, {});
      }
    } else {
      if (!mangaById.has(id)) continue;
      if ((local || hasTomb('favourites', id)) && !remoteWins(row, localMs)) continue;
      data.favourites[id] = {
        manga: mangaById.get(id) || fallbackManga(id),
        addedAt: ms(row.updated_at),
      };
      delete tombs.favourites[id];
    }
  }

  for (const row of rows.historyRows || []) {
    const id = String(row.manga_id);
    const local = data.history[id];
    const localMs = Math.max(local ? stampMs(Number(local.updatedAt)) : 0, tombMs('history', id));
    if (row.deleted_at) {
      if (local && remoteWins(row, localMs)) {
        delete data.history[id];
        remember('history', id, row, {});
      }
      continue;
    }
    if (!mangaById.has(id)) continue;
    if (row.source_id && !sourceId(row.source_id)) continue;
    if ((local || hasTomb('history', id)) && !remoteWins(row, localMs)) continue;
    const manga = mangaById.get(id) || fallbackManga(id);
    data.history[id] = {
      manga,
      sourceId: cleanSourceId(row.source_id || openableSourceId(manga)),
      chapterUrl: row.chapter_id || '',
      chapterId: row.chapter_id || '',
      chapterTitle: row.chapter_title || '',
      chapterNumber: null,
      page: Number(row.page) || 0,
      total: Number(row.chapters_count) || 0,
      percent: Number(row.percent) || 0,
      updatedAt: ms(row.updated_at),
    };
    delete tombs.history[id];
  }

  for (const row of rows.bookmarkRows || []) {
    const id = String(row.id || `${row.manga_id}:${row.chapter_id}:${row.page}`);
    const index = data.bookmarks.findIndex((b) => wireBookmarkId(b) === id);
    const local = index >= 0 ? data.bookmarks[index] : null;
    const localMs = Math.max(local ? bookmarkStampOf(local) : 0, tombMs('bookmarks', id));
    if (row.deleted_at) {
      if (local && remoteWins(row, localMs)) {
        data.bookmarks.splice(index, 1);
        remember('bookmarks', id, row, {});
      }
      continue;
    }
    if (!mangaById.has(String(row.manga_id))) continue;
    if ((local || hasTomb('bookmarks', id)) && !remoteWins(row, localMs)) continue;
    const manga = mangaById.get(row.manga_id) || fallbackManga(row.manga_id);
    const next = {
      id,
      mangaId: row.manga_id,
      manga,
      sourceId: cleanSourceId(row.source_id || openableSourceId(manga)),
      chapterUrl: row.chapter_id || '',
      chapterId: row.chapter_id || '',
      chapterTitle: row.chapter_title || '',
      page: Number(row.page) || 0,
      note: row.note || '',
      createdAt: ms(row.created_at || row.updated_at),
      updatedAt: rowStamp(row),
    };
    if (local) data.bookmarks[index] = next;
    else data.bookmarks.push(next);
    delete tombs.bookmarks[id];
  }

  for (const row of rows.mangaCategoryRows || []) {
    const mangaId = String(row.manga_id);
    const categoryId = String(row.category_id);
    const key = `${categoryId}|${mangaId}`;
    const members = data.categoryMembers[categoryId];
    const local = members ? members[mangaId] : undefined;
    const localMs = Math.max(memberStampOf(local), tombMs('mangaCategories', key));
    if (row.deleted_at) {
      // A legacy link (`true`) has no time and so is older than any removal.
      if (local && remoteWins(row, localMs)) {
        delete members[mangaId];
        remember('mangaCategories', key, row, { categoryId, mangaId });
      }
      continue;
    }
    if (!mangaById.has(mangaId)) continue;
    if ((local || hasTomb('mangaCategories', key)) && !remoteWins(row, localMs)) continue;
    if (!data.categoryMembers[categoryId]) data.categoryMembers[categoryId] = {};
    data.categoryMembers[categoryId][mangaId] = rowStamp(row) || true;
    delete tombs.mangaCategories[key];
  }

  for (const row of rows.prefRows || []) {
    if (!mangaById.has(String(row.manga_id))) continue;
    data.prefs[row.manga_id] = {
      reader_mode: row.reader_mode || '',
      brightness: Number(row.brightness) || 0,
      contrast: Number(row.contrast) || 1,
      saturation: Number(row.saturation) || 1,
      hue: Number(row.hue) || 0,
      palette: row.palette || '',
    };
  }

  for (const row of rows.updateRows || []) {
    if (!mangaById.has(String(row.manga_id))) continue;
    if (row.source_id && !sourceId(row.source_id)) continue;
    data.snapshots[row.manga_id] = {
      sourceId: cleanSourceId(row.source_id),
      chapterCount: Number(row.last_chapter_count) || 0,
      newChapters: Number(row.new_chapters_count) || 0,
      latestChapterTitle: row.latest_chapter_title || '',
      lastSyncedAt: ms(row.last_synced_at || row.updated_at),
      seen: false,
      newChapterList: [],
    };
  }

  return data;
}

function mangaRow(m, uid, updatedAt, sourceId, forcedId) {
  if (!m || !sourceIdValid(sourceId || sourceIdFromManga(m))) return null;
  // Prefer the caller's canonical library key so this manga row's id matches the
  // manga_id foreign key on the favourite/history/bookmark rows. For url-keyed
  // manga the library key is `sourceId|url`; falling back to bare m.url here
  // would make those rows reference a manga id that doesn't exist on pull.
  const id = forcedId != null && forcedId !== ''
    ? String(forcedId)
    : (m.id != null && m.id !== '' ? String(m.id) : (m.url || ''));
  if (!id) return null;
  return {
    user_id: uid,
    id,
    title: m.title || '',
    alt_titles: JSON.stringify(m.altTitles || []),
    url: m.url || '',
    public_url: m.publicUrl || m.url || '',
    rating: Number(m.rating) || -1,
    is_nsfw: m.isNsfw === true || m.contentRating === 'ADULT',
    content_rating: m.contentRating || null,
    cover_url: m.coverUrl || '',
    large_cover_url: m.largeCoverUrl || m.coverUrl || '',
    state: m.state || null,
    authors: JSON.stringify(m.authors || []),
    source_ref: encodeSourceRef(m, sourceId),
    description: m.description || '',
    tags: JSON.stringify(m.tags || []),
    updated_at: updatedAt || new Date().toISOString(),
  };
}

function mangaFromRow(row) {
  return {
    id: String(row.id || ''),
    title: row.title || '',
    altTitles: parseArray(row.alt_titles),
    url: row.url || '',
    publicUrl: row.public_url || row.url || '',
    rating: Number(row.rating) || -1,
    isNsfw: row.is_nsfw === true,
    contentRating: row.content_rating || null,
    coverUrl: row.cover_url || '',
    largeCoverUrl: row.large_cover_url || row.cover_url || '',
    state: row.state || null,
    authors: parseArray(row.authors),
    source: decodeSourceRef(row.source_ref),
    description: row.description || '',
    tags: parseArray(row.tags),
    chapters: [],
  };
}

function fallbackManga(id) {
  return { id: String(id || ''), title: String(id || 'Untitled'), url: '', source: { name: 'UNKNOWN' } };
}

function encodeSourceRef(manga, sourceId) {
  const name = sourceRefName(sourceId || sourceIdFromManga(manga));
  return JSON.stringify({ name: name || 'UNKNOWN' });
}

function decodeSourceRef(raw) {
  let value = raw;
  if (typeof raw === 'string' && raw.startsWith('{')) {
    try { value = JSON.parse(raw); } catch { return { name: '' }; }
  }
  return { name: sourceId(value) };
}

function sourceIdFromManga(manga) {
  const s = manga && manga.source;
  if (!s) return '';
  if (typeof s === 'string') return s;
  return s.name || s.id || s.type || '';
}

function sourceRefName(raw) {
  return requireSourceId(raw);
}

function openableSourceId(manga) {
  return sourceId(sourceIdFromManga(manga));
}

function parseArray(raw) {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function emptyLibraryData() {
  return {
    favourites: {},
    history: {},
    bookmarks: [],
    categories: {},
    categoryMembers: {},
    prefs: {},
    snapshots: {},
    seq: 1,
  };
}

const INITIAL_SYNC_ISO = new Date(0).toISOString();
// The oldest stamp a select can still return: INITIAL_SYNC is
// '1970-01-01T00:00:00Z', and any '1970-01-01T00:00:00.xxxZ' sorts below it.
const LEGACY_LINK_ISO = new Date(1000).toISOString();

function bookmarkStampOf(b) {
  return Math.max(stampMs(Number(b && b.updatedAt)), stampMs(Number(b && b.createdAt)));
}

function memberStampOf(value) {
  return typeof value === 'number' ? stampMs(value) : 0;
}

function iso(value) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return new Date(n).toISOString();
  if (typeof value === 'string' && value) return value;
  return new Date().toISOString();
}

function ms(value) {
  const n = Date.parse(value || '');
  return Number.isFinite(n) ? n : Date.now();
}

export default {
  status,
  hasLocalData,
  signIn,
  register,
  registerAndMigrate,
  signInAndFetch,
  signOut,
  syncNow,
  restoreFromCloud,
};
