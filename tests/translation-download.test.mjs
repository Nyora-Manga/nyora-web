import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = (await readFile(new URL('../web/core/translate/tl-worker.js', import.meta.url), 'utf8'))
  .replace(/^import .*;\n/gm, '');
function downloader({ fetch, cache, fastTimeout = false }) {
  const messages = [];
  const context = vm.createContext({
    self: { postMessage: message => messages.push(message) }, navigator: {},
    Blob, Response, Uint8Array, AbortController, clearTimeout,
    setTimeout: (callback, ms) => setTimeout(callback, fastTimeout ? 10 : ms),
    fetch, ...(cache ? { caches: { open: async () => cache } } : {}),
  });
  vm.runInContext(source + '\nglobalThis.download = fetchWithProgress;', context);
  return { download: context.download, messages };
}
const stream = chunks => new ReadableStream({ start(controller) {
  for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
  controller.close();
} });

test('translation downloads report bytes, cache size metadata, and reuse the complete model', async () => {
  let stored, calls = 0;
  const cache = { match: async () => stored?.clone(), put: async (_url, response) => { stored = response; } };
  const d = downloader({ cache, fetch: async () => { calls++; return new Response(stream([[1,2],[3,4]]), { headers: { 'Content-Length': '4' } }); } });
  assert.equal((await d.download('https://models.test/one', 'OCR model', 4)).byteLength, 4);
  const updates = d.messages.filter(m => m.stage === 'download');
  assert.equal(updates[0].pct, 0);
  assert(updates.some(m => m.loaded === 2 && m.pct === 50));
  assert.equal(updates.at(-1).pct, 100);
  assert.equal(stored.headers.get('content-length'), '4');
  await d.download('https://models.test/one', 'OCR model', 4);
  assert.equal(calls, 1, 'Cached models must not download again');
  assert.equal(d.messages.at(-1).stage, 'loading');
});

test('translation rejects partial responses without caching or claiming completion', async () => {
  let saved = false;
  const d = downloader({ cache: { match: async () => null, put: async () => { saved = true; } },
    fetch: async () => new Response(stream([[1,2]]), { headers: { 'Content-Length': '5' } }) });
  await assert.rejects(d.download('https://models.test/partial', 'OCR model'), /incomplete/);
  assert(!saved);
  assert(!d.messages.some(m => m.pct === 100));
});

test('cross-origin compressed downloads accept decoded bytes when Content-Encoding is hidden', async () => {
  let stored;
  const response = new Response(new Uint8Array(24072), { headers: { 'Content-Length': '14159' } });
  Object.defineProperty(response, 'type', { value: 'cors' });
  const d = downloader({ cache: { match: async () => null, put: async (_url, value) => { stored = value; } },
    fetch: async () => response });
  assert.equal((await d.download('https://models.test/vocab.txt', 'Japanese vocabulary')).byteLength, 24072);
  const updates = d.messages.filter(m => m.stage === 'download');
  assert(updates.slice(0, -1).every(m => m.pct === null), 'Hidden encoding makes the wire size unreliable');
  assert.equal(updates.at(-1).pct, 100);
  assert.equal(stored.headers.get('content-length'), '24072');
});

test('translation repairs a truncated cache entry and works without cache storage', async () => {
  let removed = false;
  const d = downloader({ cache: {
    match: async () => new Response(new Uint8Array([1]), { headers: { 'Content-Length': '5' } }),
    delete: async () => { removed = true; }, put: async () => {},
  }, fetch: async () => new Response(new Uint8Array([1,2,3])) });
  assert.equal((await d.download('https://models.test/repair', 'OCR model')).byteLength, 3);
  assert(removed);
  const noStorage = downloader({ fetch: async () => new Response(new Uint8Array([1,2])) });
  assert.equal((await noStorage.download('https://models.test/private', 'OCR model')).byteLength, 2);
  assert.equal(noStorage.messages[0].pct, null, 'Unknown lengths stay indeterminate');
});

test('translation aborts a stalled transfer with an actionable retry message', async () => {
  let aborted = false;
  const d = downloader({ fastTimeout: true, fetch: async (_url, { signal }) => new Response(new ReadableStream({
    start(controller) { signal.addEventListener('abort', () => { aborted = true; controller.error(new DOMException('Aborted', 'AbortError')); }); },
  })) });
  await assert.rejects(d.download('https://models.test/stalled', 'OCR model'), /download stalled.*retry/);
  assert(aborted);
});

test('estimated sizes do not reach 100% until the stream finishes', async () => {
  const d = downloader({ fetch: async () => new Response(stream([[1,2,3],[4,5,6]])) });
  await d.download('https://models.test/estimate', 'OCR model', 2);
  const updates = d.messages.filter(m => m.stage === 'download');
  assert(updates.slice(0, -1).every(m => m.pct < 100));
  assert.equal(updates.at(-1).loaded, 6);
  assert.equal(updates.at(-1).total, 6);
});
