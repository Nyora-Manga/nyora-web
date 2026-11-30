import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { projectiveMatrix, projectPoint } from '../web/core/translate/perspective.js';
import { analyseLettering } from '../web/core/translate/lettering.js';

test('perspective maps all four rectangle corners to the source text plane', () => {
  const quad = [{ x: 20, y: 15 }, { x: 195, y: 40 }, { x: 180, y: 95 }, { x: 5, y: 130 }];
  const matrix = projectiveMatrix(200, 100, quad);
  assert(matrix);
  [[0, 0], [200, 0], [200, 100], [0, 100]].forEach(([x, y], i) => {
    const point = projectPoint(matrix, x, y);
    assert(Math.abs(point.x - quad[i].x) < 1e-6);
    assert(Math.abs(point.y - quad[i].y) < 1e-6);
  });
});

test('perspective rejects folded, degenerate and non-finite geometry', () => {
  for (const quad of [
    [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
    Array(4).fill({ x: 1, y: 1 }),
    [{ x: 0, y: 0 }, { x: Infinity, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
  ]) assert.equal(projectiveMatrix(10, 10, quad), null);
  assert.equal(projectiveMatrix(0, 10, []), null);
});

test('perspective scales consistently when the reader resizes', () => {
  const quad = [{ x: 10, y: 5 }, { x: 190, y: 35 }, { x: 170, y: 90 }, { x: 5, y: 100 }];
  const original = projectiveMatrix(200, 100, quad);
  const scaled = projectiveMatrix(100, 50, quad.map(p => ({ x: p.x / 2, y: p.y / 2 })));
  const a = projectPoint(original, 80, 45), b = projectPoint(scaled, 40, 22.5);
  assert(Math.abs(a.x / 2 - b.x) < 1e-6 && Math.abs(a.y / 2 - b.y) < 1e-6);
});

function lettering({ angle = 0, bold = false, italic = false, inverted = false } = {}) {
  const width = 240, height = 120;
  const data = new Uint8ClampedArray(width * height * 4);
  const bg = inverted ? 20 : 250, ink = inverted ? 245 : 15;
  for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = bg; data[i + 3] = 255; }
  const cos = Math.cos(angle), sin = Math.sin(angle), stroke = bold ? 7 : 3;
  // Repeated E glyphs with a known baseline and stroke width, rendered by
  // inverse sampling so rotated strokes do not acquire holes.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = -sin * (x - 120) + cos * (y - 60) + 18;
    const u = cos * (x - 120) + sin * (y - 60) + 100 - (italic ? (36 - v) * 0.25 : 0);
    const col = u % 32;
    if (u >= 0 && u < 192 && v >= 0 && v < 36 && col < 24
      && (col < stroke || v < stroke || v >= 36 - stroke || Math.abs(v - 18) < stroke / 2)) {
      const i = (y * width + x) * 4; data[i] = data[i + 1] = data[i + 2] = ink;
    }
  }
  return { width, height, data };
}

test('lettering distinguishes regular, bold, italic and tilted text', () => {
  const regular = analyseLettering(lettering(), 'en');
  const bold = analyseLettering(lettering({ bold: true }), 'en');
  const italic = analyseLettering(lettering({ italic: true }), 'en');
  const tilted = analyseLettering(lettering({ angle: 12 * Math.PI / 180 }), 'en');
  assert.equal(regular?.fontWeight, 400);
  assert.equal(bold?.fontWeight, 700);
  assert.equal(regular?.fontStyle, 'normal');
  assert.equal(italic?.fontStyle, 'italic');
  assert(tilted?.quad, 'Angled text has a perspective placement');
  const top = tilted.quad[1], left = tilted.quad[0];
  const degrees = Math.atan2((top.y - left.y) * 120, (top.x - left.x) * 240) * 180 / Math.PI;
  assert(Math.abs(degrees - 12) < 3, `Measured ${degrees} degrees`);
});

test('blank and tiny crops fall back without invented geometry', () => {
  assert.equal(analyseLettering({ width: 1, height: 1, data: new Uint8ClampedArray(4) }), null);
  assert.equal(analyseLettering({ width: 100, height: 100, data: new Uint8ClampedArray(40000).fill(255) }), null);
});

test('light lettering on dark backgrounds keeps its contrast', () => {
  const result = analyseLettering(lettering({ inverted: true }), 'en');
  assert.equal(result?.color, 'rgb(245,245,245)');
  assert.equal(result?.background, 'rgb(20,20,20)');
});

test('appearance analysis failure preserves OCR results and releases temporary canvases', async () => {
  const canvases = [], messages = [];
  let analysed = false;
  class Canvas {
    constructor(width, height) { this.width = width; this.height = height; canvases.push(this); }
    getContext() { return { drawImage() {}, getImageData: () => ({ width: this.width, height: this.height, data: new Uint8ClampedArray(this.width * this.height * 4) }) }; }
  }
  const source = (await readFile(new URL('../web/core/translate/tl-worker.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
  const context = vm.createContext({ self: { postMessage: m => messages.push(m) }, OffscreenCanvas: Canvas,
    analyseLettering() { analysed = true; throw new Error('Style estimate unavailable'); } });
  vm.runInContext(source + `
    ensureEngine = async () => ({ kind: 'paddle' });
    detectTile = async () => [{ x: 40, y: 40, w: 180, h: 60 }];
    dedupe = boxes => boxes;
    refineWideBox = (_ctx, box) => box;
    sampleBg = () => 'rgb(255,255,255)';
    paddleOcrCrop = async () => 'Hello world';
    globalThis.readPage = handlePage;
  `, context);
  await context.readPage(1, { width: 300, height: 200, close() {} }, 'en');
  const result = messages.find(m => m.type === 'page-result');
  assert(analysed);
  assert.equal(result?.blocks[0].text, 'Hello world');
  assert.equal(result.blocks[0].appearance, undefined);
  assert(canvases.every(c => c.width === 1 && c.height === 1), 'Appearance and OCR canvases are released');
});
