// Source access for a host that verifies sources in its own website window (platform.sourceAccess):
// the Verify source control Explore shows beside a source, and the notice above the screen while a
// source needs a check. The host's status entries drive both; nothing here talks to a source.
import { platform } from '../core/platform.js';

// A source's Verify control opened its website, or failed to.
const OPENED = 'nyora:source-access-opened', OPEN_FAILED = 'nyora:source-access-open-failed';
// Something opened a source website outside the notice: check access again now.
export function sourceAccessOpened() { window.dispatchEvent(new CustomEvent(OPENED)); }

export const verificationInstructions = 'Complete any check, then close the window. Nyora will check the source automatically.';

export function formatCookieStatus(cookies) {
  if (cookies?.state === 'saving') return 'Saving your session…';
  if (cookies?.state === 'failed') return 'Your session could not be saved. You may need to verify again after restarting the app.';
  return '';
}

export function verificationAction(entry, recovery) {
  if (entry?.cookies?.state === 'saving') return { label: 'Saving session…', disabled: true };
  if (recovery?.state === 'checking') return { label: 'Checking…', disabled: true };
  if (entry?.phase === 'verification-opened') return { label: entry.manual ? 'Website open' : 'Verification open', disabled: true };
  return { label: entry?.phase === 'verification-required' && !entry.manual ? 'Verify source' : 'Open website', disabled: false };
}

let currentEntries = new Map(), currentRecovery = new Map();
const buttons = new Set();
function applyState(button) {
  const sourceId = button.dataset.sourceId;
  const entry = currentEntries.get(sourceId);
  const state = verificationAction(entry, currentRecovery.get(sourceId));
  button.textContent = state.label;
  button.disabled = state.disabled;
  button.title = entry && !entry.manual ? verificationInstructions : 'Open this source website';
}
// One trusted status poll updates every mounted source control. Catalog rows
// never fan out into native requests or retain disconnected button listeners.
export function updateSourceVerification(entries, recovery = new Map()) {
  currentEntries = new Map(entries.map(entry => [entry.sourceId, entry]));
  currentRecovery = recovery;
  for (const reference of buttons) {
    const button = reference.deref();
    if (!button?.isConnected) { buttons.delete(reference); continue; }
    applyState(button);
  }
}

// The host chooses the catalogue-bound target and decides whether access works.
export function sourceVerificationButton(source) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'btn btn-ghost btn-sm desktop-verify-source';
  button.dataset.sourceId = source.id;
  applyState(button); buttons.add(new WeakRef(button));
  button.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); });
  button.addEventListener('click', async (event) => {
    event.stopPropagation(); button.disabled = true;
    try {
      await platform.sourceAccess.open(source.id);
      sourceAccessOpened();
    } catch (error) {
      button.title = String(error.message || error);
      window.dispatchEvent(new CustomEvent(OPEN_FAILED, { detail: button.title }));
    } finally { applyState(button); }
  });
  return button;
}

// A recovered background request must never navigate away from current reading.
export function reloadRecoveredSource(router, sourceId, requests = []) {
  if (globalThis.window) {
    const event = new CustomEvent('nyora:source-content-recovered', { cancelable: true, detail: { sourceId, requests } });
    window.dispatchEvent(event);
    if (event.defaultPrevented) return;
  }
  const route = router.current();
  const params = route.params || {};
  const relevant = requests.some(({ operation, params: request }) => {
    if (operation === 'content.globalSearch') return route.name === 'search' && String(params.q || '').trim() === request.q;
    if (request.id !== sourceId || params.sid !== sourceId && params.source !== sourceId) return false;
    if (route.name === 'explore') return ['content.popular', 'content.latest', 'content.search', 'sources.filters'].includes(operation);
    if (route.name === 'details') return operation === 'content.details' && params.url === request.url;
    if (route.name === 'reader') return operation === 'content.pages' && params.chapterUrl === request.url;
    return false;
  });
  if (relevant) router.navigate(route.name, route.params);
}

export function createVerificationResumer(resume, changed = () => {}) {
  const consumed = new Map(), states = new Map(), running = new Map();
  function run(entry) {
    if (running.has(entry.sourceId)) return running.get(entry.sourceId).pending;
    const state = { verificationId: entry.verificationId, state: 'checking' };
    states.set(entry.sourceId, state); changed();
    const pending = Promise.resolve().then(() => resume(entry.sourceId, !!entry.manual)).then(
      () => { state.state = 'attempted'; },
      error => { state.state = 'failed'; state.error = String(error.message || error); },
    ).finally(() => { running.delete(entry.sourceId); changed(); });
    running.set(entry.sourceId, { verificationId: entry.verificationId, pending });
    return pending;
  }
  return Object.freeze({
    status: (sourceId, verificationId) => states.get(sourceId)?.verificationId === verificationId ? states.get(sourceId) : running.has(sourceId) ? { verificationId, state: 'checking' } : undefined,
    states: () => new Map(states),
    retry: run,
    async observe(entries) {
      const pending = [];
      for (const entry of entries) {
        if (entry.phase !== 'retry-required' || !entry.verificationId || entry.cookies?.state === 'saving' || consumed.get(entry.sourceId) === entry.verificationId) continue;
        if (running.has(entry.sourceId) && running.get(entry.sourceId).verificationId !== entry.verificationId) continue;
        // Claim before starting any asynchronous work, including polling/focus
        // refreshes. A missed open poll and repeated challenge still get one try.
        consumed.set(entry.sourceId, entry.verificationId);
        pending.push(run(entry));
      }
      await Promise.all(pending);
    },
  });
}

// Dismissal belongs to a UI cycle, never to the native verification ledger.
export function createVerificationNoticeState() {
  const previous = new Map(), dismissed = new Map();
  return Object.freeze({
    observe(entries) {
      const present = new Set(entries.map(entry => entry.sourceId));
      for (const id of previous.keys()) if (!present.has(id)) { previous.delete(id); dismissed.delete(id); }
      for (const entry of entries) {
        const old = previous.get(entry.sourceId);
        const renewed = old && (old.verificationId !== entry.verificationId || !entry.manual && entry.phase === 'verification-required' && old.phase !== 'verification-required');
        previous.set(entry.sourceId, { ...entry, generation: (old?.generation || 0) + (renewed ? 1 : 0) });
      }
    },
    dismiss(entries) { for (const entry of entries) dismissed.set(entry.sourceId, previous.get(entry.sourceId)?.generation || 0); },
    visible(entries, route) {
      const sourceId = ['details', 'reader'].includes(route?.name) ? route.params?.sid : route?.name === 'explore' && !route.catalog ? route.params?.source : undefined;
      const global = ['search', 'settings', 'downloads'].includes(route?.name) || route?.name === 'explore' && (!route.params?.source || route.catalog);
      if (!sourceId && !global) return [];
      return entries.filter(entry => (!sourceId || entry.sourceId === sourceId) && dismissed.get(entry.sourceId) !== previous.get(entry.sourceId)?.generation);
    },
  });
}

// The source access notice above #view: one row per source that needs a check, or a group when
// several do. access is platform.sourceAccess; reload re-renders what a recovery retried.
export function mountSourceStatus(access, { router, toast = () => {}, reload = (sourceId, requests) => reloadRecoveredSource(router, sourceId, requests) } = {}) {
  const notice = document.createElement('section');
  notice.id = 'desktop-source-status'; notice.hidden = true;
  notice.setAttribute('aria-label', 'Source access');
  // Native button/summary keys belong to this notice. Reader shortcuts would
  // otherwise consume Space to advance a page or toggle automatic scrolling.
  notice.addEventListener('keydown', event => event.stopPropagation());
  const view = document.getElementById('view');
  if (view?.parentNode) view.parentNode.insertBefore(notice, view); else document.body.append(notice);
  let refreshing = false, refreshAgain = false, active = true, renderedSignature, entries = [], expanded = false, renderedRoute, failedStatus = false;
  const visibility = createVerificationNoticeState();
  const resumer = createVerificationResumer((sourceId, manual) => access.resume(sourceId, manual, reload), () => { if (active) refresh(); });
  const routeContext = () => ({ ...(router?.current() || { name: document.body.dataset.route, params: {} }), catalog: !!document.querySelector('.modal-backdrop.open .ext-row, .modal-backdrop.open .source-row') });
  function dismiss(rows) {
    visibility.dismiss(rows); render();
    const target = view?.querySelector('button, a[href], input') || view;
    if (target && !target.hasAttribute('tabindex') && target === view) target.setAttribute('tabindex', '-1');
    target?.focus();
  }
  function render() {
    if (!active) return;
    const route = routeContext(), visible = visibility.visible(entries, route);
    const routeKey = JSON.stringify({ name: route.name, source: route.params?.sid || route.params?.source, catalog: route.catalog });
    if (routeKey !== renderedRoute) { expanded = false; renderedRoute = routeKey; }
    const signature = JSON.stringify({ routeKey, entries: visible.map(entry => ({ sourceId: entry.sourceId, phase: entry.phase, verificationId: entry.verificationId, manual: entry.manual, cookies: entry.cookies?.state, recovery: resumer.status(entry.sourceId, entry.verificationId)?.state })) });
    if (signature === renderedSignature) return;
    renderedSignature = signature;
    notice.replaceChildren(); notice.hidden = !visible.length;
    const rows = visible.map(entry => {
      const state = resumer.status(entry.sourceId, entry.verificationId);
      const row = document.createElement('div'); row.className = 'desktop-source-row'; row.dataset.sourceId = entry.sourceId;
      const status = document.createElement('p'); status.className = 'desktop-source-message'; status.setAttribute('role', 'status');
      const name = access.sourceName?.(entry.sourceId) || entry.sourceId;
      const checking = state?.state === 'checking';
      const message = entry.cookies?.state === 'saving' ? 'Saving your session…' : checking ? 'Checking source access…'
        : entry.phase === 'verification-opened' ? (entry.manual ? 'Website open.' : 'Complete the check in the website window.')
        : entry.phase === 'verification-required' && !entry.manual ? 'Source verification required.' : 'Could not load this source. Try again.';
      status.textContent = `${name}: ${message}`;
      const controls = document.createElement('div'); controls.className = 'desktop-source-actions';
      const action = verificationAction(entry, state);
      const open = document.createElement('button'); open.type = 'button'; open.className = 'btn btn-sm'; open.textContent = action.label; open.disabled = action.disabled; open.title = verificationInstructions;
      open.onclick = async () => {
        open.disabled = true;
        try { await access.open(entry.sourceId); await refresh(); }
        catch { toast('Could not open this source website. Please try again.'); open.disabled = false; }
      };
      if (entry.phase === 'retry-required' && !checking && entry.cookies?.state !== 'saving') {
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-sm'; retry.textContent = 'Try again';
        retry.onclick = () => { retry.disabled = true; void resumer.retry(entry); };
        controls.append(retry);
      }
      controls.append(open);
      const close = document.createElement('button'); close.type = 'button'; close.className = 'btn btn-ghost btn-sm desktop-source-dismiss'; close.textContent = '×'; close.setAttribute('aria-label', `Hide ${name} source notice`); close.onclick = () => dismiss([entry]);
      controls.append(close); row.append(status, controls);
      if (!entry.manual && ['verification-required', 'verification-opened'].includes(entry.phase)) {
        const guidance = document.createElement('details'); guidance.className = 'desktop-source-help';
        const summary = document.createElement('summary'); summary.textContent = 'How to verify';
        const instructions = document.createElement('p'); instructions.textContent = verificationInstructions;
        guidance.append(summary, instructions); row.append(guidance);
      }
      const session = document.createElement('p'); session.className = 'desktop-cookie-status'; session.setAttribute('role', 'status'); session.textContent = formatCookieStatus(entry.cookies);
      if (session.textContent && entry.cookies?.state !== 'saving') row.append(session);
      return row;
    });
    if (visible.length === 1) notice.append(rows[0]);
    else {
      const group = document.createElement('details'); group.className = 'desktop-source-list'; group.open = expanded;
      const summary = document.createElement('summary'); summary.textContent = `Source checks (${visible.length})`;
      const list = document.createElement('div'); list.className = 'desktop-source-list-body'; list.append(...rows);
      group.append(summary, list); group.addEventListener('toggle', () => { expanded = group.open; });
      const close = document.createElement('button'); close.type = 'button'; close.className = 'btn btn-ghost btn-sm desktop-source-dismiss desktop-source-dismiss-all'; close.textContent = '×'; close.setAttribute('aria-label', 'Hide source notices'); close.onclick = () => dismiss(visible);
      notice.append(group, close);
    }
  }
  async function refresh() {
    if (!active) return;
    if (refreshing) { refreshAgain = true; return; }
    refreshing = true;
    try {
      entries = await access.status();
      failedStatus = false;
      // Observe starts recovery but doesn't block rendering Checking or polling.
      void resumer.observe(entries);
      visibility.observe(entries);
      updateSourceVerification(entries, new Map(entries.map(entry => [entry.sourceId, resumer.status(entry.sourceId, entry.verificationId)])));
      render();
    } catch { if (!failedStatus) toast('Could not check source access. Please try again.'); failedStatus = true; }
    finally { refreshing = false; if (refreshAgain) { refreshAgain = false; refresh(); } }
  }
  const unsubscribeAccess = access.subscribe?.(refresh);
  const opened = () => refresh(), failedOpen = () => { toast('Could not open this source website. Please try again.'); };
  window.addEventListener(OPENED, opened);
  window.addEventListener(OPEN_FAILED, failedOpen);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  const timer = setInterval(() => { if (!document.hidden) refresh(); }, 750);
  const unsubscribe = router?.onChange(render);
  window.addEventListener('pagehide', () => { active = false; clearInterval(timer); unsubscribe?.(); unsubscribeAccess?.(); window.removeEventListener(OPENED, opened); window.removeEventListener(OPEN_FAILED, failedOpen); }, { once: true });
  refresh();
}
