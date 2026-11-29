// Rectangle -> convex text quadrilateral. Coordinates are in displayed pixels.
// CSS uses the same homogeneous divide as this 3x3 projective transform.
export function projectiveMatrix(width, height, quad) {
  if (!(width > 0 && height > 0) || !Number.isFinite(width + height)
      || !Array.isArray(quad) || quad.length !== 4
      || quad.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return null;
  for (let i = 0; i < 4; i++) {
    const a = quad[i], b = quad[(i + 1) % 4], c = quad[(i + 2) % 4];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 1e-6) return null;
  }
  const rows = [];
  [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], i) => {
    const { x, y } = quad[i];
    rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
    rows.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    if (Math.abs(rows[pivot][col]) < 1e-9) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col];
    for (let j = col; j < 9; j++) rows[col][j] /= divisor;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const factor = rows[r][col];
      for (let j = col; j < 9; j++) rows[r][j] -= factor * rows[col][j];
    }
  }
  const h = rows.map(row => row[8]);
  if (h.some(n => !Number.isFinite(n)) || Math.min(1, 1 + h[6], 1 + h[7], 1 + h[6] + h[7]) < 0.05) return null;
  return [h[0] / width, h[1] / height, h[2], h[3] / width, h[4] / height, h[5], h[6] / width, h[7] / height, 1];
}

export function projectPoint(h, x, y) {
  const w = h[6] * x + h[7] * y + 1;
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

export function cssProjectiveMatrix(h) {
  if (Math.abs(h[6]) < 1e-9 && Math.abs(h[7]) < 1e-9) {
    return `matrix(${[h[0], h[3], h[1], h[4], h[2], h[5]].join(',')})`;
  }
  return `matrix3d(${[h[0], h[3], 0, h[6], h[1], h[4], 0, h[7], 0, 0, 1, 0, h[2], h[5], 0, 1].join(',')})`;
}
