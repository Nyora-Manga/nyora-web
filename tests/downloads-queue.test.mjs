import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../web/screens/downloads.js', import.meta.url), 'utf8');
const platformSource = await readFile(new URL('../web/core/platform.js', import.meta.url), 'utf8');

// Top-level declarations of the screen, evaluated against fake DOM helpers.
function declaration(name) {
  const start = source.search(new RegExp(`^function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}
function node(tag, props, ...children) {
  return {
    tag, props: props || {}, children: children.flat().filter((c) => c != null && c !== false), dataset: {}, disabled: false,
    append(...items) { this.children.push(...items); }, appendChild(item) { this.children.push(item); return item; },
    prepend(...items) { this.children.unshift(...items); }, replaceChildren(...items) { this.children = items; },
  };
}
const text = (n) => (typeof n === 'string' ? n : (n?.children || []).map(text).join(' '));
const all = (n) => [n, ...(n?.children || []).filter((x) => typeof x === 'object').flatMap(all)];
const buttons = (n) => all(n).filter((x) => x.tag === 'button');
const button = (n, label) => buttons(n).find((x) => text(x) === label);

function screen(downloads, extra = {}) {
  const toasts = [];
  const deps = {
    downloads, ACTIVE: new Set(['QUEUED', 'RUNNING']), toasts,
    document: { createDocumentFragment: () => node('fragment'), activeElement: null },
    el: node, btn: (label, props) => node('button', props, label), iconBtn: (icon, onClick, title) => node('button', { onClick, 'aria-label': title }, title),
    emptyState: (message) => node('p', null, message), errorBox: (message) => node('p', null, message), chip: (label) => node('span', null, label),
    sectionHeader: (label, ...actions) => node('header', null, label, ...actions), toast: (message) => toasts.push(message), confirmDialog: async () => true,
    openOfflineReader() {}, router: { navigate() {} }, platform: { mutate: (operation) => operation(), mutateReportsErrors: false }, ...extra,
  };
  const names = ['replaceDownloadQueue', 'downloadRow', 'statusChip', 'fmtBytes', 'num', 'paintQueue'];
  const body = `const pendingQueueControls = new Set();\n${names.map(declaration).join('\n')}\nreturn { paintQueue, downloadRow, replaceDownloadQueue };`;
  return { ...Function('deps', `const {${Object.keys(deps).join(',')}} = deps;\n${body}`)(deps), toasts };
}
const host = () => ({ ...node('div'), isConnected: true, contains: () => false, querySelectorAll: () => [] });

test('an empty queue invites a download from the library instead of offering queue controls', () => {
  const navigated = [];
  const { paintQueue } = screen({ list: () => [], queuePaused: () => false }, { router: { navigate: (route) => navigated.push(route) } });
  const target = host();
  paintQueue({}, target);
  assert.match(text(target), /Ready for offline reading/);
  assert.doesNotMatch(text(target), /Pause queue|Retry failed/);
  button(target, 'Browse library').props.onClick();
  assert.deepEqual(navigated, ['library']);
});

test('an engine that can hold its queue gets per-status groups and queue controls', async () => {
  let paused = false;
  const calls = [];
  const rows = [
    { id: 'run', status: 'RUNNING', totalPages: 4, completedPages: 1 }, { id: 'wait', status: 'QUEUED' },
    { id: 'bad', status: 'FAILED', errorCode: 'DOWNLOAD_FAILED' }, { id: 'cf', status: 'FAILED', errorCode: 'SOURCE_VERIFICATION_REQUIRED' },
    { id: 'one', status: 'COMPLETED', offline: true }, { id: 'two', status: 'COMPLETED', offline: true },
  ];
  const downloads = {
    list: () => rows, queuePaused: () => paused, warnings: () => [{ message: 'Low disk space' }], error: () => null,
    pause: async () => { calls.push('pause'); paused = true; }, resume: async () => { calls.push('resume'); paused = false; },
    retryFailed: async () => { calls.push('retryFailed'); return { requeued: 1 }; },
    cancelAll: async () => { calls.push('cancelAll'); }, saveBundle: async (ids) => { calls.push(['saveBundle', ids]); return { ok: true, count: 2 }; },
  };
  const mutated = [];
  const { paintQueue, toasts } = screen(downloads, { platform: { mutate: (operation) => { mutated.push(operation); return operation(); }, mutateReportsErrors: false } });
  const target = host();
  paintQueue({}, target);
  const painted = text(target);
  for (const heading of ['Running (1)', 'Queued (1)', 'Failed (2)', 'Completed (2)']) assert.ok(painted.includes(heading), heading);
  assert.match(painted, /Low disk space/);
  assert.match(painted, /Pausing lets current chapters finish/);
  assert.equal(buttons(target).filter((b) => /^Cancel all/.test(text(b))).length, 1, 'cancel all sits on the running group only');
  assert.ok(button(target, 'Retry failed (1)'), 'verification waits are not retried in bulk');

  await button(target, 'Pause queue').props.onClick();
  assert.deepEqual(calls, ['pause']);
  assert.match(text(target), /Queued · paused \(1\)/);
  assert.ok(all(target).some((n) => n.props.class === 'progress queue-held'));
  assert.ok(all(target).some((n) => text(n) === 'Queued · paused' && n.props.class === 'sub dl-meta'));
  await button(target, 'Resume queue').props.onClick();
  await button(target, 'Retry failed (1)').props.onClick();
  await button(target, 'Cancel all (2)').props.onClick();
  await button(target, 'Save all').props.onClick();
  assert.deepEqual(calls, ['pause', 'resume', 'retryFailed', 'cancelAll', ['saveBundle', ['one', 'two']]]);
  assert.equal(mutated.length, 5, 'every control goes through platform.mutate once');
  assert.deepEqual(toasts, ['Queued 1 failed chapters', 'Downloads cancelled', 'Saved 2 chapters']);
});

test('a queue control is disabled while pending and a failure keeps the confirmed state', async () => {
  let release;
  const downloads = { list: () => [{ id: 'q', status: 'QUEUED' }], queuePaused: () => false, warnings: () => [], error: () => null,
    pause: () => new Promise((resolve, reject) => { release = reject; }) };
  for (const reports of [false, true]) {
    const { paintQueue, toasts } = screen(downloads, { platform: { mutate: (operation) => operation(), mutateReportsErrors: reports } });
    const target = host();
    paintQueue({}, target);
    const click = button(target, 'Pause queue').props.onClick();
    assert.equal(button(target, 'Pause queue').disabled, true);
    release(new Error('Disk full'));
    await click;
    assert.equal(button(target, 'Pause queue').disabled, false);
    // The screen reports the failure unless the host already does.
    assert.deepEqual(toasts, reports ? [] : ['Disk full']);
  }
});

test('an unloaded queue says so and offers a reload instead of the empty state', async () => {
  let error = 'Native store is unavailable', hydrated = 0;
  const downloads = { list: () => [], queuePaused: () => false, warnings: () => [], error: () => error, hydrate: async () => { hydrated++; error = null; } };
  const { paintQueue } = screen(downloads);
  const target = host();
  paintQueue({}, target);
  assert.match(text(target), /Native store is unavailable/);
  assert.doesNotMatch(text(target), /Ready for offline reading/);
  assert.doesNotMatch(text(target), /Pause queue/, 'an empty queue has nothing to pause');
  await button(target, 'Retry loading downloads').props.onClick();
  assert.equal(hydrated, 1);
  assert.doesNotMatch(text(target), /Native store is unavailable/);
});

test('repainting the queue restores focus to the same queue action or row button', () => {
  const focus = [];
  const make = (activeElement) => screen({}, { document: { activeElement } }).replaceDownloadQueue;
  const action = { dataset: { downloadQueueAction: 'pause' }, closest: () => null, getAttribute: () => null };
  const restored = { dataset: { downloadQueueAction: 'pause' }, disabled: false, focus: (options) => focus.push(['action', options]) };
  make(action)({ contains: (n) => n === action, replaceChildren() {}, querySelectorAll: () => [restored] }, node('fragment'));
  const rowButton = { dataset: {}, closest: () => ({ dataset: { downloadId: 'job' } }), getAttribute: (name) => (name === 'aria-label' ? 'Cancel' : null) };
  const cancel = { getAttribute: (name) => (name === 'aria-label' ? 'Cancel' : null), disabled: false, focus: (options) => focus.push(['row', options]) };
  const other = { getAttribute: () => 'Remove', focus: () => focus.push(['wrong']) };
  const row = { dataset: { downloadId: 'job' }, querySelectorAll: () => [other, cancel] };
  make(rowButton)({ contains: (n) => n === rowButton, replaceChildren() {}, querySelectorAll: (selector) => (selector === '[data-download-id]' ? [row] : []) }, node('fragment'));
  make(null)({ contains: () => false, replaceChildren() {}, querySelectorAll: () => [restored] }, node('fragment'));
  assert.deepEqual(focus, [['action', { preventScroll: true }], ['row', { preventScroll: true }]]);
});

test('the browser platform runs mutations as they are', async () => {
  const { platform } = await import('../web/core/platform.js');
  assert.equal(await platform.mutate(() => 7), 7);
  await assert.rejects(platform.mutate(() => { throw new Error('nope'); }), /nope/);
  assert.match(platformSource, /^ {2}async mutate\(/m);
});
