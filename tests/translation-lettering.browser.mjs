import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdir } from 'node:fs/promises';

const base = process.env.NYORA_TEST_URL || 'http://127.0.0.1:8899';
const engine = process.env.IOS_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const browser = await (engine === 'webkit' ? webkit : chromium).launch(engine === 'chromium' ? { channel: 'chrome' } : {});
await mkdir('test-results/translation-lettering', { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1000 }, reducedMotion: 'reduce' });
  await page.route('**/lettering-test', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="/styles.css"><style>
    body{display:block;margin:24px;background:#eee;color:#222;font:14px sans-serif}h1{font-size:22px}
    .samples{display:grid;grid-template-columns:320px 320px;gap:12px 32px}
    .reader{position:relative;width:320px;height:auto;min-height:0;overflow:visible;background:white}
    .reader img{display:block;width:100%;height:auto}.label{margin-bottom:6px}
    </style><h1>Automatic lettering — source / translated</h1><div class="samples"></div>` }));
  await page.goto(base + '/lettering-test');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const analysis = await page.evaluate(async () => {
    const { analyseLettering } = await import('/core/translate/lettering.js');
    const { projectiveMatrix } = await import('/core/translate/perspective.js');
    const { attachOverlay } = await import('/core/translate/overlay.js');
    const results = [], handles = [], blocks = [];
    window.__lettering = { handles, blocks };
    function textCanvas(weight, italic, angle = 0) {
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 140;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 320, 140); ctx.translate(160, 70); ctx.rotate(angle * Math.PI / 180);
      ctx.fillStyle = '#151515'; ctx.font = `${italic ? 'italic' : 'normal'} ${weight} 30px Arial`; ctx.textAlign = 'center';
      ctx.fillText('HELLO WORLD', 0, 8);
      return canvas;
    }
    const cases = [
      { name: 'Regular', weight: 400, italic: false, angle: 0 },
      { name: 'Bold', weight: 700, italic: false, angle: 0 },
      { name: 'Italic', weight: 400, italic: true, angle: 0 },
      { name: 'Bold italic, tilted', weight: 700, italic: true, angle: 12 },
      { name: 'Tilted left', weight: 400, italic: false, angle: -12 },
    ];
    const fixtures = cases.map(c => ({ ...c, canvas: textCanvas(c.weight, c.italic, c.angle) }));
    // Warp real rendered glyphs through an independently specified plane.
    const original = textCanvas(700, false);
    const source = original.getContext('2d').getImageData(0, 0, 320, 140);
    const tapered = document.createElement('canvas'); tapered.width = 320; tapered.height = 140;
    const ctx = tapered.getContext('2d'), pixels = ctx.createImageData(320, 140);
    const quad = [{ x: 0, y: 0 }, { x: 320, y: 30 }, { x: 320, y: 110 }, { x: 0, y: 140 }];
    const forward = projectiveMatrix(320, 140, quad);
    // Invert the homography with DOMMatrix, separate from the pixel analyser.
    const inverse = new DOMMatrix([forward[0], forward[3], 0, forward[6], forward[1], forward[4], 0, forward[7], 0, 0, 1, 0, forward[2], forward[5], 0, 1]).inverse();
    for (let y = 0; y < 140; y++) for (let x = 0; x < 320; x++) {
      const p = inverse.transformPoint(new DOMPoint(x, y));
      const sx = Math.round(p.x / p.w), sy = Math.round(p.y / p.w), i = (y * 320 + x) * 4;
      for (let c = 0; c < 3; c++) pixels.data[i + c] = sx >= 0 && sx < 320 && sy >= 0 && sy < 140 ? source.data[(sy * 320 + sx) * 4 + c] : 255;
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
    fixtures.push({ name: 'Perspective', canvas: tapered, perspective: true });
    for (const fixture of fixtures) {
      const { canvas, ...spec } = fixture;
      const appearance = analyseLettering(canvas.getContext('2d').getImageData(0, 0, 320, 140), 'en');
      results.push({ ...spec, appearance });
      for (const translated of [false, true]) {
        const section = document.createElement('section'), label = document.createElement('div'); label.className = 'label';
        label.textContent = fixture.name + (translated ? ' · translation' : ' · original');
        const pane = document.createElement('div'); pane.className = 'reader';
        const img = document.createElement('img'); img.src = canvas.toDataURL(); pane.append(img);
        section.append(label, pane); document.querySelector('.samples').append(section); await img.decode();
        if (translated) {
          const block = { x: 0, y: 0, w: 320, h: 140, bg: 'rgb(255,255,255)', appearance };
          const handle = attachOverlay(img); handle.setBlocks([block], ['BONJOUR LE MONDE'], null);
          handles.push(handle); blocks.push(block);
        }
      }
    }
    return results;
  });
  console.log(JSON.stringify(analysis));
  for (const sample of analysis.filter(c => !c.perspective)) {
    assert.equal(sample.appearance?.fontWeight, sample.weight, sample.name + ' weight');
    assert.equal(sample.appearance?.fontStyle, sample.italic ? 'italic' : 'normal', sample.name + ' slant');
    if (sample.angle) {
      assert(sample.appearance.quad, sample.name + ' placement');
      const [a, b] = sample.appearance.quad;
      const degrees = Math.atan2((b.y - a.y) * 140, (b.x - a.x) * 320) * 180 / Math.PI;
      assert(Math.abs(degrees - sample.angle) < 3, sample.name + ' angle');
    }
  }
  const perspective = analysis.at(-1).appearance?.quad;
  assert(perspective, 'Tapered lettering produces a quadrilateral');
  const side = (a, b) => Math.hypot((a.x - b.x) * 320, (a.y - b.y) * 140);
  assert(side(perspective[0], perspective[3]) > side(perspective[1], perspective[2]) * 1.15, 'Perspective keeps the larger left edge');
  await page.screenshot({ path: `test-results/translation-lettering/${engine}.png`, fullPage: true });
  const layout = await page.evaluate(async () => {
    const frames = async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); };
    await frames();
    const nodes = [...document.querySelectorAll('.tl-block')];
    const style = nodes.map(el => ({ weight: getComputedStyle(el).fontWeight, italic: getComputedStyle(el).fontStyle, size: parseFloat(getComputedStyle(el).fontSize),
      fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 }));
    const transformed = document.querySelector('.tl-perspective'), before = transformed.getBoundingClientRect();
    let mutations = 0;
    const observer = new MutationObserver(records => { mutations += records.length; });
    observer.observe(transformed, { attributes: true, attributeFilter: ['style'] });
    transformed.closest('.reader').dispatchEvent(new Event('scroll')); await frames();
    const scrollMutations = mutations;
    transformed.closest('.reader').style.width = '160px'; await frames();
    const after = transformed.getBoundingClientRect(); observer.disconnect();
    // Malformed metadata falls back, and translation remains text rather than HTML.
    const block = { ...window.__lettering.blocks[0], appearance: { quad: Array(4).fill({ x: NaN, y: 0 }), fontStyle: 'url(bad)', fontWeight: 999 } };
    window.__lettering.handles[0].setBlocks([block], ['<b>שלום</b>'], null); await frames();
    const first = document.querySelector('.tl-block');
    const safe = first.textContent === '<b>שלום</b>' && first.querySelector('b') === null && first.dir === 'auto' && !first.classList.contains('tl-perspective');
    window.__lettering.handles.forEach(handle => handle.destroy());
    return { style, scrollMutations, resizeRatio: after.width / before.width, safe, remaining: document.querySelectorAll('.tl-overlay').length };
  });
  assert(layout.style.every(s => s.fits), 'Fitted text stays inside each local text plane');
  assert(layout.style[0].size <= 31, 'Short translations do not grow beyond the estimated source font size');
  assert.equal(layout.style[1].weight, '700');
  assert.equal(layout.style[2].italic, 'italic');
  assert.equal(layout.scrollMutations, 0);
  assert(Math.abs(layout.resizeRatio - 0.5) < 0.02, 'Perspective follows reader resizing');
  assert(layout.safe); assert.equal(layout.remaining, 0); assert.deepEqual(errors, []);
  console.log(`PASS (${engine}): real font analysis, perspective, emphasis, fitting, resizing, safe fallback, and cleanup.`);
} finally { await browser.close(); }
