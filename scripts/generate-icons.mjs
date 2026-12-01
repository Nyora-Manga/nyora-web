// Renders every raster icon from the SVG sources in web/brand/ and web/favicon.svg:
//   node scripts/generate-icons.mjs
// The mark itself lives in web/brand/mark.svg; core/ui.js inlines the same path.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const WEB = new URL('../web/', import.meta.url);
const svg = async (name) => readFile(new URL(name, WEB), 'utf8');
const markPath = (await svg('brand/mark.svg')).match(/ d="([^"]+)"/)[1];

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function rasterize(source, size) {
  await page.setViewportSize({ width: size, height: size });
  const url = 'data:image/svg+xml;base64,' + Buffer.from(source).toString('base64');
  await page.setContent(`<style>html,body{margin:0;background:transparent}img{display:block}</style><img src="${url}" width="${size}" height="${size}">`);
  await page.locator('img').evaluate((img) => img.decode());
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

// An .ico whose entries are PNGs (Windows Vista and later, every browser).
export function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at); header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

const tile = await svg('favicon.svg');
const square = await svg('brand/icon-square.svg');
const maskable = await svg('brand/icon-maskable.svg');
const out = (name) => new URL(name, WEB);

const favicons = [];
for (const size of [16, 32, 48]) favicons.push({ size, data: await rasterize(tile, size) });
await writeFile(out('favicon-16.png'), favicons[0].data);
await writeFile(out('favicon-32.png'), favicons[1].data);
await writeFile(out('favicon.ico'), ico(favicons));
await writeFile(out('icon.png'), await rasterize(tile, 192));
await writeFile(out('icon-192.png'), await rasterize(tile, 192));
await writeFile(out('icon-512.png'), await rasterize(tile, 512));
await writeFile(out('icon-512-maskable.png'), await rasterize(maskable, 512));
// iOS rounds the corners itself and shows transparency as black.
await writeFile(out('apple-touch-icon.png'), await rasterize(square, 180));

await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent((await svg('brand/_og.html')).replaceAll('MARK', markPath));
await page.evaluate(() => document.fonts.ready);
await writeFile(out('og.png'), await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }));

await browser.close();
console.log('icons written to web/');
