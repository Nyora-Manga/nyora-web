import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadingCache, createMemoryStore, cacheKeys } from '../web/core/reading-cache.js';
import {
  createReadingPipeline, createBrowserBackend, createImageFetcher, preloadCount, PRELOAD_CHOICES,
} from '../web/core/reading-pipeline.js';
import { createScheduler, withRetry, constrainedConnection } from '../web/core/reading-scheduler.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const objectUrls = (() => { let n = 0; const live = new Set(); return { live,
  createObjectURL: () => { const url = `blob:test/${++n}`; live.add(url); return url; },
  revokeObjectURL: (url) => live.delete(url) }; })();

const chapters = Array.from({ length: 12 }, (_, c) => ({
  sourceId: 'data:fixture', mangaId: 'https://example.org/m', chapterId: `https://example.org/m/${c}`,
}));
const pagesOf = (ref) => Array.from({ length: 3 }, (_, i) => ({ url: `https://cdn.example/${encodeURIComponent(ref.chapterId)}/${i}.jpg?exp=${Date.now()}` }));

function harness({ fail = () => false, constrained = () => false, gate = null, retry } = {}) {
  const store = createMemoryStore();
  const cache = createReadingCache({ store, limitBytes: 1e9 });
  const fetched = [], listed = [];
  let online = true;
  const fetchBytes = async (url) => {
    fetched.push(url);
    if (gate) await gate(url);
    if (fail(url)) throw new Error('HTTP 502');
    return { bytes: new TextEncoder().encode(url).buffer, type: 'image/jpeg' };
  };
  const backend = createBrowserBackend({ cache, fetchBytes, objectUrls });
  const pipeline = createReadingPipeline({
    backend, constrained,
    loadPages: async (ref) => { listed.push(ref.chapterId); if (!online) throw new Error('offline'); return { pages: pagesOf(ref) }; },
    retry: retry || { foreground: [1, 1], background: [1], options: { wait: async () => {}, online: () => true } },
  });
  return { pipeline, cache, store, fetched, listed, offline() { online = false; } };
}

test('a page fetched once opens from the cache, even with the network gone', async () => {
  const h = harness();
  const ctx = await h.pipeline.chapterPages(chapters[0]);
  const url = await h.pipeline.page(ctx, 1);
  assert.match(url, /^blob:/);
  h.offline();
  const again = await h.pipeline.chapterPages(chapters[0]);
  assert.equal(again.pages.length, 3);
  assert.match(await h.pipeline.page(again, 1), /^blob:/);
  assert.equal(h.fetched.length, 1, 'the image was fetched once');
});

test('the cache key ignores the signed URL a page list returns', async () => {
  const h = harness();
  const ctx = await h.pipeline.chapterPages(chapters[0]);
  await h.pipeline.page(ctx, 0);
  const fresh = { ...ctx, pages: ctx.pages.map((p) => ({ url: p.url + '&rotated=1' })) };
  await h.pipeline.page(fresh, 0);
  assert.equal(h.fetched.length, 1);
});

test('object URLs are counted and revoked when the last holder lets go', async () => {
  const h = harness();
  const ctx = await h.pipeline.chapterPages(chapters[0]);
  const a = await h.pipeline.page(ctx, 0), b = await h.pipeline.page(ctx, 0);
  assert.equal(a, b);
  h.pipeline.release(ctx.key(0));
  assert.ok(objectUrls.live.has(a));
  h.pipeline.release(ctx.key(0));
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.ok(!objectUrls.live.has(a));
});

test('a failed page retries with backoff and reports its state, then succeeds', async () => {
  let failures = 2;
  const h = harness({ fail: () => failures-- > 0 });
  const ctx = await h.pipeline.chapterPages(chapters[0]);
  const states = [];
  assert.match(await h.pipeline.page(ctx, 0, { onStatus: (s) => states.push(s) }), /^blob:/);
  assert.deepEqual(states, ['retrying', 'retrying']);
  assert.equal(h.fetched.length, 3);
});

test('a page that keeps failing rejects once its retries run out', async () => {
  const h = harness({ fail: () => true });
  const ctx = await h.pipeline.chapterPages(chapters[0]);
  await assert.rejects(h.pipeline.page(ctx, 0), /502/);
  assert.equal(h.fetched.length, 3);
});

test('withRetry waits for a connection without spending an attempt', async () => {
  let online = false, calls = 0;
  const states = [];
  const result = await withRetry(async () => { calls++; if (calls < 3) throw new Error('net'); return 'ok'; }, {
    delays: [1], online: () => online, wait: async () => {},
    waitOnline: async () => { online = true; }, onStatus: (s) => states.push(s),
  });
  assert.equal(result, 'ok');
  assert.deepEqual(states, ['offline', 'retrying', 'retrying']);
});

test('withRetry backs off on the schedule with jitter', async () => {
  const waits = [];
  await assert.rejects(withRetry(async () => { throw new Error('x'); }, {
    delays: [1000, 3000], online: () => true, random: () => 1, wait: async (ms) => { waits.push(ms); },
  }), /x/);
  assert.deepEqual(waits, [1200, 3600]);
});

test('the scheduler runs visible pages before pages ahead, and never lets background starve them', async () => {
  const scheduler = createScheduler({ concurrency: 1, backgroundConcurrency: 1 });
  const order = [];
  const block = deferred();
  const job = (name) => async () => { order.push(name); if (name === 'first') await block.promise; };
  scheduler.schedule({ run: job('first'), priority: 0 });
  scheduler.schedule({ run: job('bg-chapter-2'), priority: 20000, background: true });
  scheduler.schedule({ run: job('bg-chapter-1'), priority: 10000, background: true });
  scheduler.schedule({ run: job('ahead'), priority: 10 });
  scheduler.schedule({ run: job('visible'), priority: 1 });
  block.resolve();
  for (let i = 0; i < 20; i++) await tick();
  assert.deepEqual(order, ['first', 'visible', 'ahead', 'bg-chapter-1', 'bg-chapter-2']);
});

test('the scheduler keeps background work inside its own budget', async () => {
  const scheduler = createScheduler({ concurrency: 4, backgroundConcurrency: 2 });
  const block = deferred();
  for (let i = 0; i < 6; i++) scheduler.schedule({ run: () => block.promise, background: true, priority: i });
  await tick();
  assert.deepEqual(scheduler.stats(), { active: 2, activeBackground: 2, queued: 4 });
  scheduler.schedule({ run: () => block.promise, priority: 0 });
  await tick();
  assert.equal(scheduler.stats().active, 3, 'the reader still gets a slot');
  block.resolve();
});

test('a queued background task is promoted when the reader needs it', async () => {
  const scheduler = createScheduler({ concurrency: 1, backgroundConcurrency: 1 });
  const order = [], block = deferred();
  scheduler.schedule({ run: async () => { order.push('busy'); await block.promise; } });
  const bg = scheduler.schedule({ run: async () => order.push('preloaded page'), background: true, priority: 10000 });
  scheduler.schedule({ run: async () => order.push('ahead'), priority: 50 });
  bg.promote(0);
  block.resolve();
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(order, ['busy', 'preloaded page', 'ahead']);
});

test('preloading fetches the next N chapters, lists and images, in reading order', async () => {
  const h = harness();
  const seen = [];
  await h.pipeline.preload(chapters.slice(1, 4), { onChapter: (ctx) => seen.push(ctx.ref.chapterId) });
  assert.deepEqual(seen, chapters.slice(1, 4).map((c) => c.chapterId));
  assert.equal(h.fetched.length, 9);
  // Opening a preloaded chapter is instant: list and pages come from the cache.
  const before = h.listed.length;
  h.offline();
  const ctx = await h.pipeline.chapterPages(chapters[2]);
  assert.match(await h.pipeline.page(ctx, 2), /^blob:/);
  assert.equal(h.fetched.length, 9);
  assert.equal(h.listed.length, before + 1, 'only the background revalidation tried the network');
});

test('preloads are marked so an unread one can expire sooner; reading clears the mark', async () => {
  const h = harness();
  await h.pipeline.preload([chapters[1]]);
  const marked = async () => (await h.store.load()).filter((row) => row.preloaded).map((row) => row.key).sort();
  const ctx = await h.pipeline.chapterPages(chapters[1]);
  // Opening the chapter read its list; its pages are still unread preloads.
  assert.deepEqual(await marked(), ctx.pages.map((_, i) => ctx.key(i)).sort());
  assert.ok((await marked()).includes(ctx.key(0)));
  await h.pipeline.page(ctx, 0);
  assert.ok(!(await marked()).includes(ctx.key(0)), 'an opened page is no longer a preload');
  assert.ok((await marked()).includes(ctx.key(1)));
});

test('cancelling a preload stops the chapters still queued', async () => {
  const gateOpen = deferred();
  const h = harness({ gate: () => gateOpen.promise });
  const control = new AbortController();
  const run = h.pipeline.preload(chapters.slice(1, 11), { signal: control.signal });
  for (let i = 0; i < 10; i++) await tick();
  control.abort();
  gateOpen.resolve();
  await run;
  assert.ok(h.fetched.length <= 3, `fetched ${h.fetched.length} images after cancelling`);
});

test('preloading pauses on a constrained connection', async () => {
  const h = harness({ constrained: () => true });
  const results = await h.pipeline.preload(chapters.slice(1, 4));
  assert.equal(results[0].skipped, 'constrained');
  assert.equal(h.fetched.length, 0);
  assert.equal(constrainedConnection({ saveData: true }), true);
  assert.equal(constrainedConnection({ effectiveType: '2g' }), true);
  assert.equal(constrainedConnection({ type: 'cellular' }), true);
  assert.equal(constrainedConnection({ effectiveType: '4g', type: 'wifi' }), false);
  assert.equal(constrainedConnection(undefined), false);
});

test('a reader page joins a preload already fetching it instead of fetching twice', async () => {
  const gateOpen = deferred();
  const h = harness({ gate: () => gateOpen.promise });
  const preload = h.pipeline.preload([chapters[1]]);
  for (let i = 0; i < 10; i++) await tick();
  const ctx = await h.pipeline.chapterPages(chapters[1]);
  const page = h.pipeline.page(ctx, 0);
  gateOpen.resolve();
  assert.match(await page, /^blob:/);
  await preload;
  assert.equal(h.fetched.filter((u) => u.endsWith('/0.jpg?exp=' + u.split('exp=')[1])).length, 1);
  assert.equal(h.fetched.length, 3);
});

test('preload count: Off/1/3/5/10, legacy prefetch switch, per-title off', () => {
  assert.deepEqual(PRELOAD_CHOICES, [0, 1, 3, 5, 10]);
  assert.equal(preloadCount({}), 1);
  assert.equal(preloadCount({ preloadChapters: 5 }), 5);
  assert.equal(preloadCount({ preloadChapters: 7 }), 1);
  assert.equal(preloadCount({ prefetch: false }), 0);
  assert.equal(preloadCount({ preloadChapters: 10, prefetch: true }, { prefetch: false }), 0);
});

test('the image fetcher reads a CORS-enabled CDN directly and proxies a host that refuses', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.mode || '']);
    if (url.startsWith('https://open.cdn/')) return new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/png' } });
    if (url.startsWith('https://shut.cdn/')) throw new TypeError('Failed to fetch');
    if (url.startsWith('https://proxy/')) return new Response(new Uint8Array([3]), { headers: { 'content-type': 'image/webp' } });
    throw new Error('unexpected ' + url);
  };
  const fetchBytes = createImageFetcher({ fetchImpl, proxyUrl: (url, headers) => `https://proxy/image?u=${encodeURIComponent(url)}&h=${encodeURIComponent('Referer:' + headers.Referer)}` });
  assert.equal((await fetchBytes('https://open.cdn/1.png')).type, 'image/png');
  assert.equal((await fetchBytes('https://shut.cdn/1.png', { Referer: 'https://site/' })).type, 'image/webp');
  await fetchBytes('https://shut.cdn/2.png', { Referer: 'https://site/' });
  assert.equal(calls.filter(([url]) => url.startsWith('https://shut.cdn/')).length, 1, 'a refusing host is not asked again');
  await assert.rejects(createImageFetcher({ proxyUrl: (u) => u, fetchImpl: async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) })('/image?u=x'), /web page/);
});

test('covers are cached under the manga, not their URL', async () => {
  const h = harness();
  const manga = { url: 'https://example.org/m', coverUrl: 'https://cdn/cover.jpg?token=1' };
  const hit = await h.pipeline.cover('data:fixture', manga);
  assert.equal(hit.key, cacheKeys.cover('data:fixture', manga.url));
  h.offline();
  const again = await h.pipeline.cover('data:fixture', { ...manga, coverUrl: 'https://cdn/cover.jpg?token=2' });
  assert.match(again.url, /^blob:/);
  assert.equal(h.fetched.length, 1);
});

test('the reader keeps a short rolling window warm ahead of the current page, never the whole chapter', async () => {
  const { aheadWindow, AHEAD_PAGES } = await import('../web/core/reading-pipeline.js');
  assert.deepEqual(aheadWindow(0, 100, AHEAD_PAGES.narrow), [1, 2, 3, 4, 5]);
  assert.deepEqual(aheadWindow(97, 100, AHEAD_PAGES.wide), [98, 99]);
  assert.deepEqual(aheadWindow(99, 100, AHEAD_PAGES.wide), []);
  assert.ok(AHEAD_PAGES.narrow < AHEAD_PAGES.wide && AHEAD_PAGES.wide < 100);
});
