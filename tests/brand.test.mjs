import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const mark = (await read('web/brand/mark.svg')).match(/ d="([^"]+)"/)[1];

test('every copy of the mark draws the same path', async () => {
  const ui = (await read('web/core/ui.js')).match(/BRAND_MARK_PATH = '([^']+)'/)[1];
  assert.equal(ui, mark);
  for (const file of ['web/favicon.svg', 'web/index.html', 'web/brand/app-icon.svg', 'web/brand/icon-square.svg', 'web/brand/icon-maskable.svg', 'web/brand/mask-icon.svg']) {
    assert.ok((await read(file)).includes(`d="${mark}"`), `${file} draws the mark`);
  }
});

test('the wordmark has no trailing full stop', async () => {
  for (const file of ['web/app.js', 'web/index.html', 'web/styles.css', 'web/desktop.css', 'web/screens/welcome.js']) {
    const source = await read(file);
    assert.doesNotMatch(source, /brand-dot|brand-initial/, file);
    assert.doesNotMatch(source, /content:\s*"\."/, file);
  }
});

test('the mark is outlines, not text that depends on installed fonts', async () => {
  for (const file of ['web/favicon.svg', 'web/brand/mark.svg', 'web/brand/app-icon.svg', 'web/brand/icon-square.svg', 'web/brand/icon-maskable.svg', 'web/brand/mask-icon.svg']) {
    const source = await read(file);
    assert.doesNotMatch(source, /<text\b/, file);
    assert.match(source, /fill-rule="evenodd"/, `${file} knocks the letters out of the disc`);
  }
});
