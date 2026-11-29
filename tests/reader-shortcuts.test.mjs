import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../web/screens/reader.js', import.meta.url), 'utf8');

test('reader keys turn pages but ignore app shortcuts, editing targets and open modals', () => {
  const start = source.indexOf('  function onKey(e) {');
  const end = source.indexOf("  document.addEventListener('keydown', onKey);", start);
  assert.ok(start > 0 && end > start, 'reader keydown handler found');
  const calls = [];
  let modal = false;
  const handler = Function('$', 'mode', 'pageStep', 'toggleFit', 'auto', 'goReadingChapter', 'translate', 'bumpSpeed', 'jumpTo', 'st', 'backToDetails', source.slice(start, end) + '; return onKey;')(
    () => modal, 'PAGED', value => calls.push(['page', value]), () => calls.push(['fit']), { toggle: () => calls.push(['auto']) }, value => calls.push(['chapter', value]), false, () => {}, () => {}, { pages: [1] }, () => {});
  const event = overrides => ({ key: 'f', target: { tagName: 'BUTTON' }, preventDefault() { this.defaultPrevented = true; }, ...overrides });
  for (const value of [event({ ctrlKey: true }), event({ metaKey: true }), event({ altKey: true }), event({ isComposing: true }), event({ defaultPrevented: true }), event({ target: { tagName: 'INPUT' } }), event({ target: { tagName: 'SPAN', isContentEditable: true } }), event({ composedPath: () => [{ tagName: 'TEXTAREA' }, { tagName: 'CUSTOM-INPUT' }] })]) handler(value);
  modal = true; handler(event()); modal = false;
  assert.deepEqual(calls, [], 'editing, app shortcuts and modals never invoke reader actions');
  handler(event()); handler(event({ key: 'ArrowRight' })); handler(event({ key: 'N' }));
  assert.deepEqual(calls, [['fit'], ['page', 1], ['chapter', 1]]);
});
