// Source access UI for a host that verifies sources in its own window (platform.sourceAccess):
// the notice state, automatic resume after a check, the Verify source control's wording, and
// Explore's use of both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as status from '../web/desktop/source-status.js';

const { verificationAction } = status;
const read = (path) => readFile(new URL(`../web/${path}`, import.meta.url), 'utf8');
const entry=(sourceId,patch={})=>({sourceId,phase:'verification-required',verificationId:'cycle-1',...patch});

test('shared Explore exposes the Verify source control for catalog, picker and active browse without filtering CF rows', async () => {
  const result = await read('screens/explore.js');
  assert.match(result, /verifyButton\(e\)/);
  assert.equal((result.match(/verifyButton\(src\)/g) || []).length, 2);
  assert.match(result, /return platform\.sourceAccess \? sourceVerificationButton\(source\) : null;/);
  assert.match(result, /platform\.sourceAccess\n\s+\? 'Use Verify source to check access\. Complete any check, then close the window\. Nyora will check the source automatically\.'/);
  const { platform } = await import('../web/core/platform.js');
  assert.equal(platform.sourceAccess, null, 'the browser has no source window, so no control and no notice');
});

test('automatic resume claims each closed verification ID once, including a missed open poll, and waits for saving', async () => {
  assert.equal(typeof status.createVerificationResumer, 'function');
  const calls = [];
  const resumer = status.createVerificationResumer(async (sourceId, manual) => { calls.push([sourceId, manual]); });
  const entry = { sourceId: 'data:ATSUMOE', phase: 'retry-required', verificationId: 'first-open', manual: false, cookies: { state: 'saving' } };
  await resumer.observe([entry]); assert.deepEqual(calls, []);
  entry.cookies.state = 'saved';
  await Promise.all([resumer.observe([entry]), resumer.observe([entry])]);
  assert.deepEqual(calls, [['data:ATSUMOE', false]]);
  await resumer.observe([{ ...entry, phase: 'verification-required' }, entry]);
  assert.equal(calls.length, 1, 'continued challenge cannot loop');
  await resumer.observe([{ ...entry, verificationId: 'second-open', manual: true, cookies: { state: 'failed' } }]);
  assert.deepEqual(calls.at(-1), ['data:ATSUMOE', true], 'in-memory access can resume with persistence warning');
});

test('automatic resume failure is retained once per close and never opens another window', async () => {
  assert.equal(typeof status.createVerificationResumer, 'function');
  let count = 0;
  const resumer = status.createVerificationResumer(async () => { count++; throw new Error('Still needs verification'); });
  const entry = { sourceId: 'data:ATSUMOE', phase: 'retry-required', verificationId: 'failed-open' };
  await resumer.observe([entry]); await resumer.observe([entry]);
  assert.equal(count, 1);
  assert.equal(resumer.status(entry.sourceId, entry.verificationId).state, 'failed');
});

test('closed network/read failure offers an explicit retry rather than claiming another verification is required', async () => {
  assert.deepEqual(verificationAction({ phase: 'retry-required', manual: false }, { state: 'failed' }), { label: 'Open website', disabled: false });
  assert.deepEqual(verificationAction({ phase: 'verification-required', manual: false }), { label: 'Verify source', disabled: false });
  let count = 0, resolve;
  const resumer = status.createVerificationResumer(() => { count++; return new Promise(done => { resolve = done; }); });
  const entry = { sourceId: 'data:ATSUMOE', phase: 'retry-required', verificationId: 'network-failure' };
  assert.equal(typeof resumer.retry, 'function');
  const retry = resumer.retry(entry);
  await Promise.resolve(); assert.equal(resumer.status(entry.sourceId, entry.verificationId).state, 'checking');
  const duplicate = resumer.retry(entry); await Promise.resolve(); assert.equal(count, 1);
  resolve(); await Promise.all([retry, duplicate]);
});

test('new close cycle waits for an older resume without consuming or losing the new verification ID', async () => {
  let finish;
  const calls = [];
  const resumer = status.createVerificationResumer(async id => { calls.push(id); if (calls.length === 1) await new Promise(done => { finish = done; }); });
  const entry = { sourceId: 'data:ATSUMOE', phase: 'retry-required', verificationId: 'old-close' };
  const first = resumer.observe([entry]); await Promise.resolve();
  try {
    await resumer.observe([{ ...entry, verificationId: 'new-close' }]);
    assert.equal(calls.length, 1, 'another cycle must not share or race an older pending request');
  } finally { finish(); await first; }
  await resumer.observe([{ ...entry, verificationId: 'new-close' }]);
  assert.equal(calls.length, 2, 'new cycle must remain unconsumed until its actual retry');
});

test('Explore resumes matching failed SEARCH in place and ignores stale recovery without resetting mode/query/results', async () => {
  const result = await read('screens/explore.js');
  const start = result.indexOf('  _onSourceContentRecovered = ');
  const end = result.indexOf("  window.addEventListener('nyora:source-content-recovered'", start);
  assert(start >= 0 && end > start, 'Explore needs a checked recovery handler');
  const calls = [];
  const state = { screen: 'browse', mode: 'SEARCH', query: 'fixture query', page: 2, browseRequestPage: 2, browseFilters: [], browseError: 'Verification required', browseLoading: false, entries: [{ id: 'existing-page' }] };
  const root = { isConnected: true }, sourceId = 'data:ATSUMOE';
  const handler = Function('root', 'router', 'state', 'store', 'loadBrowse', `let _onSourceContentRecovered; ${result.slice(start, end)} return _onSourceContentRecovered;`)(root, { current: () => ({ name: 'explore' }) }, state, { source: { id: sourceId } }, (...args) => calls.push(args));
  const event = (operation = 'content.search', params = { id: sourceId, q: 'fixture query', page: 2 }) => ({ detail: { sourceId, requests: [{ operation, params }] }, prevented: false, preventDefault() { this.prevented = true; } });
  const matching = event(); handler(matching); assert(matching.prevented); assert.deepEqual(calls, [[2, true]]);
  const stale = event('content.popular', { id: sourceId, page: 1 }); handler(stale); assert(stale.prevented); assert.equal(calls.length, 1);
  const otherQuery = event('content.search', { id: sourceId, q: 'old query', page: 2 }); handler(otherQuery); assert(otherQuery.prevented); assert.equal(calls.length, 1);
  assert.equal(state.mode, 'SEARCH'); assert.equal(state.query, 'fixture query'); assert.deepEqual(state.entries, [{ id: 'existing-page' }]);
  root.isConnected = false; const disposed = event(); handler(disposed); assert.equal(disposed.prevented, false);
});

test('automatic session saving shows progress/failure only and no cookie counts or solved claims', () => {
  assert.equal(typeof status.formatCookieStatus, 'function');
  const format = status.formatCookieStatus;
  assert.equal(format({ state: 'saved', persistentCookies: 1, sessionCookies: 2 }), '');
  assert.equal(format({ state: 'saved', persistentCookies: 0, sessionCookies: 1 }), '');
  assert.equal(format({ state: 'saved', persistentCookies: 0, sessionCookies: 0 }), '');
  assert.equal(format({ state: 'saving' }), 'Saving your session…');
  assert.match(format({ state: 'failed' }), /could not be saved/);
  assert(!format({ state: 'failed' }).includes('Save cookies'));
  assert.equal(format({ state: 'idle' }), '');
  for (const state of ['saved', 'saving', 'failed', 'idle']) assert(!/solved|verified/i.test(format({ state, persistentCookies: 2, sessionCookies: 0 })));
});

test('source views only show their active source; global screens retain compact access to pending checks',()=>{
  const state=status.createVerificationNoticeState(),entries=[entry('data:ACTIVE'),entry('data:OTHER')];state.observe(entries);
  for(const route of [{name:'details',params:{sid:'data:ACTIVE'}},{name:'reader',params:{sid:'data:ACTIVE'}},{name:'explore',params:{source:'data:ACTIVE'}}])assert.deepEqual(state.visible(entries,route).map(row=>row.sourceId),['data:ACTIVE']);
  for(const name of ['search','settings','downloads'])assert.equal(state.visible(entries,{name,params:{}}).length,2);
  assert.equal(state.visible(entries,{name:'explore',params:{}}).length,2);
  assert.equal(state.visible(entries,{name:'library',params:{}}).length,0);
});
test('route-only navigation changes visibility even when native pending entries stay identical',()=>{
  const state=status.createVerificationNoticeState(),entries=[entry('data:ACTIVE'),entry('data:OTHER')];state.observe(entries);
  assert.equal(state.visible(entries,{name:'details',params:{sid:'data:ACTIVE'}})[0].sourceId,'data:ACTIVE');
  assert.equal(state.visible(entries,{name:'reader',params:{sid:'data:OTHER'}})[0].sourceId,'data:OTHER');
});
test('dismissal leaves native pending intact and survives save/close updates, but a fresh cycle resurfaces',()=>{
  const state=status.createVerificationNoticeState(),original=entry('data:ACTIVE',{phase:'verification-opened'}),entries=[original];state.observe(entries);state.dismiss(entries);
  const closed=[{...original,phase:'retry-required',cookies:{state:'saved'}}];state.observe(closed);
  assert.equal(state.visible(closed,{name:'details',params:{sid:'data:ACTIVE'}}).length,0);assert.equal(original.phase,'verification-opened');
  const fresh=[{...closed[0],verificationId:'cycle-2'}];state.observe(fresh);assert.equal(state.visible(fresh,{name:'details',params:{sid:'data:ACTIVE'}}).length,1);
});
test('a renewed actual challenge resurfaces once; repeated polls and cookie saves do not undo dismissal',()=>{
  const state=status.createVerificationNoticeState(),route={name:'search',params:{}},entries=[entry('data:ACTIVE')];state.observe(entries);state.dismiss(entries);state.observe(entries);assert.equal(state.visible(entries,route).length,0);
  state.observe([{...entries[0],phase:'retry-required'}]);state.observe(entries);assert.equal(state.visible(entries,route).length,1);
  state.dismiss(entries);state.observe([{...entries[0],cookies:{state:'failed'}}]);assert.equal(state.visible(entries,route).length,0);
  state.observe([]);state.observe(entries);assert.equal(state.visible(entries,route).length,1);
});

test('the notice reloads only the screens a recovered request belongs to', () => {
  const calls = [];
  const router = (name, params) => ({ current: () => ({ name, params }), navigate: (...args) => calls.push(args) });
  status.reloadRecoveredSource(router('details', { sid: 'data:A', url: '/t' }), 'data:A', [{ operation: 'content.details', params: { id: 'data:A', url: '/t' } }]);
  status.reloadRecoveredSource(router('reader', { sid: 'data:A', chapterUrl: '/c' }), 'data:A', [{ operation: 'content.details', params: { id: 'data:A', url: '/t' } }]);
  status.reloadRecoveredSource(router('search', { q: 'blue' }), 'data:B', [{ operation: 'content.globalSearch', params: { q: 'blue' } }]);
  assert.deepEqual(calls, [['details', { sid: 'data:A', url: '/t' }], ['search', { q: 'blue' }]]);
});

test('the app mounts the source access notice only for a host with source access', async () => {
  const app = await read('app.js');
  assert.match(app, /^if \(platform\.sourceAccess\) mountSourceStatus\(platform\.sourceAccess, \{ router, toast \}\);$/m);
  const source = await read('desktop/source-status.js');
  assert.doesNotMatch(source, /nyoraDesktop|NYORA_DESKTOP|NYORA_SERVICES|nyora:native-/, 'the notice talks to the host only through platform.sourceAccess');
});
