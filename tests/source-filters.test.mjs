import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as filters from '../web/desktop/source-filter-state.js';
import { platform } from '../web/core/platform.js';

const options = { multipleTags: true, tagsExclusion: true, searchWithFilters: true,
  tags: [{ key: 'id-1', title: 'Adventure' }, { key: 'id-2', title: 'Drama' }],
  filters: [{ name: 'Sort', typeName: 'text', values: ['ALPHABETICAL', 'UPDATED'] }, { name: 'State', typeName: 'text', values: ['ONGOING', 'FINISHED'] }, { name: 'Year', typeName: 'text', values: [] }] };

test('a temporary genre outage keeps the applied genre keys while sorting changes', () => {
  assert.deepEqual(filters.toWireFilters({ Tags: ['id-1'], Sort: 'ALPHABETICAL' }, { ...options, tags: [], tagsUnavailable: true }), [
    { name: 'Tags', type: 'text', value: 'id-1' }, { name: 'Sort', type: 'text', value: 'ALPHABETICAL' },
  ]);
});

test('genre selection keeps include and exclude mutually exclusive and preserves opaque keys', () => {
  const draft = { Tags: ['id-1'], 'Excluded tags': [] };
  const next = filters.setTag(draft, 'id-1', 'exclude', options);
  assert.deepEqual(next.Tags, []); assert.deepEqual(next['Excluded tags'], ['id-1']);
  assert.deepEqual(draft.Tags, ['id-1']);
});

test('single-genre sources replace the prior selection', () => {
  assert.deepEqual(filters.setTag({ Tags: ['id-1'] }, 'id-2', 'include', { ...options, multipleTags: false }).Tags, ['id-2']);
});

test('wire filters preserve source keys, omit defaults, and reject stale preset options', () => {
  assert.deepEqual(filters.toWireFilters({ Tags: ['id-1', 'removed'], State: 'FINISHED', Sort: 'ALPHABETICAL', Year: '', Locale: 'en' }, options), [
    { name: 'Tags', type: 'text', value: 'id-1' }, { name: 'Sort', type: 'text', value: 'ALPHABETICAL' }, { name: 'State', type: 'text', value: 'FINISHED' },
  ]);
});

test('a source that cannot combine search with filters rejects the combination', () => {
  assert.match(filters.validateFilterDraft({ Tags: ['id-1'] }, { ...options, searchWithFilters: false }, 'hero'), /search/i);
  assert.equal(filters.validateFilterDraft({}, { ...options, searchWithFilters: false }, 'hero'), '');
  assert.match(filters.validateFilterDraft({ Year: 'not a year' }, options, ''), /year/i);
});

test('multi-value axes round trip and prune stale values while single-value sources stay single', () => {
  const multi = { ...options, filters: [...options.filters.filter((f) => f.name !== 'State'), { name: 'State', values: ['ONGOING', 'FINISHED'], multiple: true }] };
  const wire = filters.toWireFilters({ State: ['ONGOING', 'removed', 'FINISHED', 'ONGOING'] }, multi);
  assert.deepEqual(wire, [{ name: 'State', type: 'text', value: 'ONGOING,FINISHED' }]);
  assert.deepEqual(filters.toWireFilters(filters.draftFromWire(wire), multi), wire);
  assert.deepEqual(filters.toWireFilters({ State: ['ONGOING', 'FINISHED'] }, options), [{ name: 'State', type: 'text', value: 'ONGOING' }]);
});

test('filter labels name known axes and values and humanise the rest', () => {
  assert.equal(filters.filterLabel('Sort'), 'Sort by');
  assert.equal(filters.filterLabel('ALPHABETICAL_DESC'), 'Title · Z–A');
  assert.equal(filters.filterLabel('SOME_VALUE'), 'Some value');
});

// ── Explore browse state ─────────────────────────────────────────────────────

const explore = await readFile(new URL('../web/screens/explore.js', import.meta.url), 'utf8');
function inner(name) {
  const start = explore.indexOf(`  async function ${name}(`) >= 0 ? explore.indexOf(`  async function ${name}(`) : explore.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  return explore.slice(start, explore.indexOf('\n  }\n', start) + 4);
}
function browser(api, state) {
  const calls = [];
  const deps = { api, state, store: { source: { id: 'src' } }, root: { isConnected: true },
    renderBrowse: () => calls.push('render'), syncExploreCache: () => calls.push('cache'), friendlyBrowseError: (m) => `friendly ${m}` };
  const fns = Function('deps', `const {${Object.keys(deps).join(',')}} = deps;\n${inner('loadBrowse')}\n${inner('applySourceFilters')}\nreturn { loadBrowse, applySourceFilters };`)(deps);
  return { ...fns, calls };
}
const fresh = (over = {}) => ({ mode: 'POPULAR', query: '', entries: [], page: 1, hasNext: false, browseLoading: false, browseError: null, browseToken: 0, browseFilters: [], browseRequestPage: 1, ...over });

test('a failed Load more keeps the last page that arrived, so the retry asks for the same page', async () => {
  let fail = true;
  const state = fresh({ entries: [{ url: 'a' }], page: 1, hasNext: true });
  const { loadBrowse } = browser({ popular: async (id, page) => { if (fail) throw new Error('timeout'); return { entries: [{ url: `p${page}` }], hasNextPage: true }; } }, state);
  await loadBrowse(2);
  assert.equal(state.page, 1);
  assert.equal(state.browseRequestPage, 2);
  assert.equal(state.browseError, 'friendly timeout');
  fail = false;
  await loadBrowse(state.page + 1);
  assert.equal(state.page, 2);
  assert.deepEqual(state.entries.map((e) => e.url), ['a', 'p2']);
});

test('clearing the search drops a request still in flight', async () => {
  let release;
  const state = fresh({ mode: 'SEARCH', query: 'hero' });
  const { loadBrowse, calls } = browser({ search: () => new Promise((resolve) => { release = resolve; }) }, state);
  const pending = loadBrowse(1);
  assert.equal(state.browseLoading, true);
  state.query = '';
  await loadBrowse(1);
  assert.equal(state.browseLoading, false);
  assert.equal(state.hasNext, false);
  assert.ok(calls.includes('cache'));
  release({ entries: [{ url: 'stale' }], hasNextPage: true });
  await pending;
  assert.deepEqual(state.entries, []);
});

test('applied filters reach the source search and start over at page 1', async () => {
  const requests = [];
  const state = fresh({ entries: [{ url: 'old' }], page: 3, hasNext: true });
  const { applySourceFilters } = browser({ search: async (...args) => { requests.push(args); return { entries: [], hasNextPage: false }; } }, state);
  const wire = [{ name: 'Sort', type: 'text', value: 'UPDATED' }];
  applySourceFilters(wire, '');
  assert.equal(state.mode, 'SEARCH');
  assert.notEqual(state.browseFilters, wire);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [['src', '', 1, wire]]);
  applySourceFilters([], '');
  assert.equal(state.mode, 'POPULAR');
});

test('Explore opens the source filter panel the build supplies', () => {
  assert.match(explore, /^import \{ openSourceFilters \} from '\.\.\/desktop\/source-filters\.js';$/m);
  assert.match(explore, /if\(store\.source\) openSourceFilters\(\{el,btn,modal,api,source:store\.source,/);
  assert.match(explore, /api\.search\(src\.id, state\.query, page, state\.browseFilters\)/);
});
