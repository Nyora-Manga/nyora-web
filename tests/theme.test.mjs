// One look in two variants: the store stamps data-theme and nothing else colour
// related, and preferences left by the retired colour-scheme, custom-accent and
// dark-style options are dropped instead of applied.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';

const saved = { appearance: 'LIGHT', accent: '#00ff00', colorScheme: 'miku', darkStyle: 'BLACK', interfaceLayout: 'IOS_GLASS', gridSize: 'L' };
const storage = new Map([['nyora.prefs', JSON.stringify(saved)]]);
const attributes = {};
const styles = {};
const element = () => ({
  dataset: {},
  classList: { toggle() {} },
  style: { setProperty: (key, value) => { styles[key] = value; } },
  setAttribute: (key, value) => { attributes[key] = value; },
});
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};
globalThis.document = { documentElement: element(), body: element(), querySelector: () => null };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: '', platform: 'MacIntel', maxTouchPoints: 0 }, configurable: true });

const { store } = await import('../web/core/store.js');

test('retired colour and layout preferences are dropped on load and on save', () => {
  const prefs = store.get();
  for (const key of ['accent', 'colorScheme', 'darkStyle', 'interfaceLayout']) assert.equal(key in prefs, false, key);
  assert.equal(prefs.gridSize, 'L', 'other saved preferences survive');
  store.set({ gridSize: 'S', accent: 'totoro', darkStyle: 'SOFT', interfaceLayout: 'STANDARD' });
  const written = JSON.parse(storage.get('nyora.prefs'));
  for (const key of ['accent', 'colorScheme', 'darkStyle', 'interfaceLayout']) assert.equal(key in written, false, key);
  assert.equal(written.gridSize, 'S');
});

test('the theme is only the dark or light variant, with the accent left to styles.css', () => {
  store.applyTheme();
  assert.equal(attributes['data-theme'], 'LIGHT');
  assert.equal('--accent' in styles, false);
  assert.equal('--on-accent' in styles, false);
  assert.equal('data-ui-layout' in attributes, false, 'no layout attribute: Standard is the only layout');
});

test('styles.css carries exactly the two palettes', async () => {
  const css = await readFile(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.match(css, /:root,\n:root\[data-theme="DARK"\] \{[^}]*--paper: #161112;[^}]*--accent: #F1CCC6;/);
  assert.match(css, /--accent: #98515E;/);
  assert.doesNotMatch(css, /soft-dark|scheme-card|accent-picker/);
});
