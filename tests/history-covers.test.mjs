import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoverBackfill, coverHeaders } from '../web/core/cover-backfill.js';

test('cover headers come from the source domain, else the manga page', () => {
  assert.deepEqual(coverHeaders({ source: { domain: 'site.example' } }), { Referer: 'https://site.example/' });
  // A synced entry keeps only the source's name; its page URL still names the site.
  assert.deepEqual(coverHeaders({ source: { name: 'X' }, publicUrl: 'https://site.example/m/1' }), { Referer: 'https://site.example/' });
  assert.deepEqual(coverHeaders({ url: 'https://site.example/m/1' }), { Referer: 'https://site.example/' });
  assert.equal(coverHeaders({ url: '/m/1' }), undefined);
});

test('cover backfill tries the library, then the card cache, then details, once per title', async () => {
  const persisted = [];
  let detailCalls = 0;
  const backfill = createCoverBackfill({
    favourites: () => [{ manga: { url: 'https://s/a', coverUrl: 'https://c/a-new.jpg' } }],
    cachedManga: (url) => (url === 'https://s/b' ? { coverUrl: 'https://c/b.jpg' } : null),
    details: async (sid, url) => { detailCalls++; return { manga: { url, coverUrl: `https://c/${url.slice(-1)}-d.jpg` } }; },
    persist: (manga, sid, fields) => persisted.push([manga.url, sid, fields.coverUrl]),
  });
  assert.equal((await backfill({ url: 'https://s/a', coverUrl: 'https://c/a-old.jpg' }, 'src')).coverUrl, 'https://c/a-new.jpg');
  assert.equal((await backfill({ url: 'https://s/b' }, 'src')).coverUrl, 'https://c/b.jpg');
  assert.equal((await backfill({ url: 'https://s/c' }, 'src')).coverUrl, 'https://c/c-d.jpg');
  await backfill({ url: 'https://s/c' }, 'src');
  assert.equal(detailCalls, 1, 'details are asked once per title per visit');
  assert.deepEqual(persisted.map((p) => p[2]), ['https://c/a-new.jpg', 'https://c/b.jpg', 'https://c/c-d.jpg']);
  // The same broken URL is not a replacement.
  const none = createCoverBackfill({ details: async () => ({ manga: { coverUrl: 'https://c/x.jpg' } }) });
  assert.equal(await none({ url: 'https://s/x', coverUrl: 'https://c/x.jpg' }, 'src'), null);
});
