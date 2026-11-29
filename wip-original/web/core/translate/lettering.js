// Bounded, optional pixel analysis. This estimates block-level lettering; it
// does not identify fonts or transfer emphasis between individual words.
const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] || 0;
};
const rgb = values => `rgb(${values.map(Math.round).join(',')})`;

function components(mask, width, height) {
  const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length), result = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let head = 0, tail = 1, minX = width, maxX = 0, minY = height, maxY = 0;
    queue[0] = start; seen[start] = 1;
    while (head < tail) {
      const p = queue[head++], x = p % width, y = Math.floor(p / width);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (const n of [x > 0 ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width]) {
        if (n >= 0 && n < mask.length && mask[n] && !seen[n]) { seen[n] = 1; queue[tail++] = n; }
      }
    }
    if (tail >= 4) result.push({ points: queue.slice(0, tail), minX, maxX, minY, maxY, h: maxY - minY + 1 });
  }
  return result;
}

function orientation(points, width, height) {
  const bins = new Uint32Array(Math.ceil(Math.hypot(width, height) * 2) + 4);
  const score = degrees => {
    bins.fill(0);
    const angle = degrees * Math.PI / 180, sin = Math.sin(angle), cos = Math.cos(angle);
    for (const [x, y] of points) bins[Math.round(-x * sin + y * cos + bins.length / 2)]++;
    return bins.reduce((sum, n) => sum + n * n, 0);
  };
  const upright = score(0);
  let best = upright, angle = 0;
  for (let a = -28; a <= 28; a += 2) {
    const s = score(a);
    if (s > best) { best = s; angle = a; }
  }
  const coarse = angle;
  for (let a = coarse - 1; a <= coarse + 1; a += 0.5) {
    const s = score(a);
    if (s > best) { best = s; angle = a; }
  }
  return best > upright * 1.08 && Math.abs(angle) >= 2 && Math.abs(angle) < 28 ? angle * Math.PI / 180 : 0;
}

function strokeWeight(mask, width, height, glyphHeight, lang) {
  const distance = new Float32Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (mask[i]) distance[i] = Math.min(
      1 + (x ? distance[i - 1] : 0), 1 + (y ? distance[i - width] : 0),
      Math.SQRT2 + (x && y ? distance[i - width - 1] : 0),
      Math.SQRT2 + (x + 1 < width && y ? distance[i - width + 1] : 0));
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    const i = y * width + x;
    if (mask[i]) distance[i] = Math.min(distance[i],
      1 + (x + 1 < width ? distance[i + 1] : 0), 1 + (y + 1 < height ? distance[i + width] : 0),
      Math.SQRT2 + (x + 1 < width && y + 1 < height ? distance[i + width + 1] : 0),
      Math.SQRT2 + (x && y + 1 < height ? distance[i + width - 1] : 0));
  }
  const ridges = [];
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x, d = distance[i];
    if (d >= 1 && d >= distance[i - 1] && d >= distance[i + 1] && d >= distance[i - width] && d >= distance[i + width]) ridges.push(d * 2 - 1);
  }
  const ratio = quantile(ridges, lang === 'en' ? 0.8 : 0.5) / glyphHeight;
  // CJK glyphs have more strokes in the same em square. Stay conservative.
  const heavy = lang === 'en'
    ? ratio >= 0.16 || (ratio > 0.15 && quantile(ridges, 0.5) / glyphHeight > 0.1)
    : ratio >= 0.105;
  return heavy ? 700 : 400;
}

function italicSlant(glyphs, width, lang) {
  const candidates = glyphs.filter(g => g.h >= 10 && g.maxX - g.minX < g.h * 1.5);
  if (candidates.length < 3) return false;
  const score = shear => candidates.reduce((sum, g) => {
    const bins = new Uint16Array(width + g.h + 4);
    for (const p of g.points) {
      const x = p % width, y = Math.floor(p / width);
      bins[Math.round(x - g.minX + shear * (y - g.minY) + g.h / 2)]++;
    }
    return sum + bins.reduce((s, n) => s + n * n, 0) / g.points.length;
  }, 0);
  const upright = score(0);
  let best = upright, slant = 0;
  for (let s = -0.36; s <= 0.361; s += 0.03) {
    const value = score(s);
    if (value > best) { best = value; slant = s; }
  }
  return slant >= 0.12 && best > upright * (lang === 'en' ? 1.07 : 1.14);
}

function lineFit(points) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
  let numerator = 0, denominator = 0;
  for (const [x, y] of points) { numerator += (x - mx) * (y - my); denominator += (x - mx) ** 2; }
  const slope = denominator ? numerator / denominator : 0, intercept = my - slope * mx;
  const residual = Math.sqrt(points.reduce((s, [x, y]) => s + (y - slope * x - intercept) ** 2, 0) / n);
  return { slope, intercept, residual };
}

// Only infer taper for a clear single line. Different line lengths in a
// centred speech bubble must not be mistaken for perspective foreshortening.
function taperEdges(points, minX, maxX, minY, maxY) {
  const width = maxX - minX, height = maxY - minY;
  if (width < height * 2.5) return null;
  const rows = new Uint32Array(Math.ceil(height) + 2);
  for (const [, y] of points) rows[Math.floor(y - minY)]++;
  const peak = Math.max(...rows);
  let bands = 0, active = false;
  for (const n of rows) { if (n > peak * 0.15) { if (!active) bands++; active = true; } else active = false; }
  if (bands !== 1) return null;
  const tops = [], bottoms = [];
  for (let bin = 0; bin < 8; bin++) {
    const ys = points.filter(([x]) => Math.min(7, Math.floor((x - minX) / width * 8)) === bin).map(p => p[1]);
    if (ys.length < 10) return null;
    const x = minX + (bin + 0.5) * width / 8;
    tops.push([x, quantile(ys, 0.03)]); bottoms.push([x, quantile(ys, 0.97)]);
  }
  const top = lineFit(tops), bottom = lineFit(bottoms);
  const change = (bottom.slope - top.slope) * width;
  const leftH = (bottom.slope - top.slope) * minX + bottom.intercept - top.intercept;
  const rightH = leftH + change;
  if (Math.abs(change) < height * 0.18 || Math.min(leftH, rightH) < height * 0.45
      || Math.max(leftH, rightH) / Math.min(leftH, rightH) > 1.8
      || top.residual > height * 0.08 || bottom.residual > height * 0.08) return null;
  return { top, bottom };
}

export function analyseLettering({ data, width, height }, lang = 'ja') {
  if (width < 12 || height < 12 || width * height > 320 * 320 || data.length < width * height * 4) return null;
  const histogram = new Uint32Array(32), luminance = new Uint8Array(width * height);
  for (let i = 0; i < luminance.length; i++) {
    luminance[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
    histogram[luminance[i] >> 3]++;
  }
  let mode = 0;
  for (let i = 1; i < 32; i++) if (histogram[i] > histogram[mode]) mode = i;
  if (histogram[mode] < luminance.length * 0.45) return null; // Artwork / gradients.
  const backgroundPixels = [[], [], []], inkPixels = [[], [], []];
  const bgLum = mode * 8 + 4;
  const distances = Array.from(luminance, l => Math.abs(l - bgLum));
  const contrast = quantile(distances, 0.99);
  if (contrast < 45) return null;
  const mask = new Uint8Array(luminance.length);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = distances[i] > Math.max(35, contrast * 0.55) ? 1 : 0;
    if (luminance[i] >> 3 === mode) for (let c = 0; c < 3; c++) backgroundPixels[c].push(data[i * 4 + c]);
  }
  const glyphs = components(mask, width, height).filter(g => g.h >= 4 && g.points.length < mask.length * 0.18
    && g.minX > 0 && g.minY > 0 && g.maxX < width - 1 && g.maxY < height - 1);
  const ink = glyphs.flatMap(g => Array.from(g.points));
  if (glyphs.length < 2 || ink.length < 50 || ink.length > mask.length * 0.45) return null;
  for (const i of ink) for (let c = 0; c < 3; c++) inkPixels[c].push(data[i * 4 + c]);
  const points = ink.map(i => [i % width - width / 2, Math.floor(i / width) - height / 2]);
  // A narrow vertical Japanese column is not a rotated horizontal baseline.
  const xSpan = Math.max(...glyphs.map(g => g.maxX)) - Math.min(...glyphs.map(g => g.minX));
  const ySpan = Math.max(...glyphs.map(g => g.maxY)) - Math.min(...glyphs.map(g => g.minY));
  const angle = xSpan > ySpan * 1.2 ? orientation(points, width, height) : 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const aligned = points.map(([x, y]) => [cos * x + sin * y, -sin * x + cos * y]);
  const xs = aligned.map(p => p[0]), ys = aligned.map(p => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const w = Math.ceil(maxX - minX) + 3, h = Math.ceil(maxY - minY) + 3;
  const straight = new Uint8Array(w * h);
  const cleanMask = new Uint8Array(mask.length);
  for (const i of ink) cleanMask[i] = 1;
  // Inverse sampling preserves solid strokes during deskewing.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x + minX - 1, v = y + minY - 1;
    const px = Math.round(cos * u - sin * v + width / 2), py = Math.round(sin * u + cos * v + height / 2);
    if (px >= 0 && px < width && py >= 0 && py < height) straight[y * w + x] = cleanMask[py * width + px];
  }
  const straightGlyphs = components(straight, w, h);
  const glyphHeight = quantile(straightGlyphs.filter(g => g.h > h * 0.2).map(g => g.h), 0.65);
  if (glyphHeight < 8) return null;
  const result = {
    fontWeight: strokeWeight(straight, w, h, glyphHeight, lang),
    fontStyle: italicSlant(straightGlyphs, w, lang) ? 'italic' : 'normal',
    // A relative em size survives image resize and avoids enlarging short
    // translations to fill all the whitespace surrounding the source letters.
    fontSize: glyphHeight / height * (lang === 'en' ? 1.35 : 1.15),
    color: rgb(inkPixels.map(p => quantile(p, 0.5))),
    background: rgb(backgroundPixels.map(p => quantile(p, 0.5))),
  };
  const taper = taperEdges(aligned, minX, maxX, minY, maxY);
  if (angle || taper) {
    const padding = Math.max(3, glyphHeight * 0.12);
    const left = minX - padding, right = maxX + padding;
    const top = x => taper ? taper.top.slope * x + taper.top.intercept - padding : minY - padding;
    const bottom = x => taper ? taper.bottom.slope * x + taper.bottom.intercept + padding : maxY + padding;
    const quad = [[left, top(left)], [right, top(right)], [right, bottom(right)], [left, bottom(left)]]
      .map(([x, y]) => ({ x: (cos * x - sin * y + width / 2) / width, y: (sin * x + cos * y + height / 2) / height }));
    if (quad.every(p => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1)) result.quad = quad;
  }
  return result;
}
