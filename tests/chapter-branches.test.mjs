import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chapterBranch, chaptersForBranch } from '../web/core/chapter-branches.js';
import { nearestSlide } from '../web/screens/reader/slides.js';
import { platform } from '../web/core/platform.js';

test('chapter navigation stays in the selected translation branch, including unnamed branches', () => {
  const chapters = [{ url: '/a1', branch: 'A' }, { url: '/b1', branch: 'B' }, { url: '/a2', branch: 'A' }, { url: '/none', branch: null }];
  assert.deepEqual(chaptersForBranch(chapters, '/a1'), [chapters[0], chapters[2]]);
  assert.deepEqual(chaptersForBranch(chapters, '/none'), [chapters[3]]);
  assert.deepEqual(chaptersForBranch(chapters, '/missing'), chapters);
  assert.equal(chapterBranch({}), chapterBranch({ branch: null }));
});

test('paged slides are located by their horizontal centre, or vertical centre for a vertical track', () => {
  const slides = [{ left: 0, top: -800, width: 600, height: 800 }, { left: 0, top: 0, width: 600, height: 800 }, { left: 0, top: 800, width: 600, height: 800 }];
  assert.equal(nearestSlide({ left: 0, top: 0, width: 600, height: 800 }, slides, true), 1);
  assert.equal(nearestSlide({ left: 0, top: 0, width: 600, height: 800 }, [{ left: -600, top: 0, width: 600, height: 800 }, slides[1]], false), 1);
  // RTL tracks lay slides out right to left; physical rects still find the centred one.
  assert.equal(nearestSlide({ left: 0, top: 0, width: 600, height: 800 }, [{ left: 600, top: 0, width: 600, height: 800 }, { left: 0, top: 0, width: 600, height: 800 }], false), 1);
});

const details = await readFile(new URL('../web/screens/details.js', import.meta.url), 'utf8');
const inner = (source, name) => {
  const found = source.match(new RegExp(`\n  (async )?function ${name}\\(`));
  const start = found ? found.index + 1 : -1;
  assert.ok(start >= 0, `${name} exists`);
  return source.slice(start, source.indexOf('\n  }\n', start) + 4);
};

test('reading one translation never marks another read', async () => {
  const en = [1, 2, 3].map((n) => ({ url: `en${n}`, number: n, branch: 'English' }));
  const es = [1, 2, 3].map((n) => ({ url: `es${n}`, number: n, branch: 'Español' }));
  const readingOrder = [...en, ...es].sort((a, b) => b.number - a.number);
  const ascByNumber = readingOrder.slice().reverse();
  const overrides = { read: new Set(), unread: new Set() };
  const make = Function('deps', `const { chapterBranch, readingOrder, ascByNumber, overrides, mangaId, lastReadChapterUrl, saveOverrides } = deps;
    ${inner(details, 'derivedRead')}\n${inner(details, 'markPreviousRead')}\nreturn { derivedRead, markPreviousRead };`);
  const { derivedRead, markPreviousRead } = make({ chapterBranch, readingOrder, ascByNumber, overrides, mangaId: 'm', lastReadChapterUrl: () => 'en2', saveOverrides() {} });
  const read = derivedRead();
  assert.deepEqual(readingOrder.filter(read).map((c) => c.url).sort(), ['en1', 'en2']);
  await markPreviousRead(es[1]);
  assert.deepEqual([...overrides.read].sort(), ['es1', 'es2']);
});

test('the browser offers neither the vertical pages mode nor the branch picker', async () => {
  assert.equal(platform.readerVerticalPages, false);
  assert.equal(platform.chapterBranchPicker, false);
  const reader = await readFile(new URL('../web/screens/reader.js', import.meta.url), 'utf8');
  const settings = await readFile(new URL('../web/screens/settings.js', import.meta.url), 'utf8');
  assert.match(reader, /const READER_MODES = \['WEBTOON', 'PAGED', 'PAGED_RTL', \.\.\.\(platform\.readerVerticalPages \? \['VERTICAL'\] : \[\]\)\];/);
  assert.match(reader, /\.\.\.\(platform\.readerVerticalPages \? \[\{ label: 'Vertical', value: 'VERTICAL' \}\] : \[\]\)/);
  assert.match(settings, /\.\.\.\(platform\.readerVerticalPages \? \[\{ value: 'VERTICAL', label: 'Vertical pages' \}\] : \[\]\)/);
  assert.match(details, /platform\.chapterBranchPicker \? branchSelect : null/);
  assert.match(reader, /st\.chapters = chaptersForBranch\(/);
  const styles = await readFile(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.match(styles, /\.chapter-branch-cta \{ display: contents; \}/);
});
