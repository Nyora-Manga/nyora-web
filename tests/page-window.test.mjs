import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageWindow } from '../web/screens/reader/page-window.js';

// A minimal DOM: one root holding page nodes, with replaceWith and image events.
function dom() {
  const root = { children: [], querySelectorAll: () => root.children.filter((n) => n.className === 'reader-page' && n.dataset.page != null) };
  const node = (tag) => {
    const n = { tag, className: '', dataset: {}, style: {}, listeners: {}, attributes: {},
      get isConnected() { return root.children.includes(n); },
      setAttribute(k, v) { n.attributes[k] = v; },
      replaceWith(other) { const i = root.children.indexOf(n); if (i >= 0) root.children[i] = other; },
      addEventListener(name, fn) { (n.listeners[name] ||= []).push(fn); },
      fire(name) { for (const fn of n.listeners[name] || []) fn(); } };
    return n;
  };
  globalThis.document = { createElement: node };
  return { root, node };
}

test('a failed page stays with its fallback, so a host can recover the same image in place', () => {
  const { root, node } = dom();
  const images = [];
  const win = createPageWindow({ createImage: (page, index) => { const img = node('img'); img.className = 'reader-page'; img.dataset.page = String(index); img.src = page.url; images[index] = img; return img; } });
  root.children.push(...[0, 1, 2, 3].map((i) => win.slot({ url: `p${i}` }, i)));
  win.update(root, 0);
  const failed = images[0];
  const fallback = node('div'); fallback.className = 'reader-page reader-page-broken';
  failed.replaceWith(fallback); failed.fire('error');
  win.update(root, 1);
  assert.equal(failed.src, 'p0', 'the failed image is not released while its fallback is shown');
  // The host restores it in place and it loads: from then on the window bounds it as usual.
  fallback.replaceWith(failed); failed.fire('load');
  win.update(root, 3);
  assert.notEqual(failed.src, 'p0');
  assert.equal(root.children[0].className, 'reader-page');
  assert.equal(root.children[0].tag, 'div');
});

test('pages outside the window are released back to placeholders', () => {
  const { root, node } = dom();
  const images = [];
  const win = createPageWindow({ createImage: (page, index) => { const img = node('img'); img.className = 'reader-page'; img.dataset.page = String(index); img.src = page.url; images[index] = img; return img; } });
  root.children.push(...[0, 1, 2, 3].map((i) => win.slot({ url: `p${i}` }, i)));
  win.update(root, 0);
  assert.deepEqual(root.children.map((n) => n.tag), ['img', 'img', 'div', 'div']);
  win.update(root, 3);
  assert.deepEqual(root.children.map((n) => n.tag), ['div', 'div', 'img', 'img']);
  assert.match(images[0].src, /^data:image\/gif/);
});
