import { projectiveMatrix, cssProjectiveMatrix } from './perspective.js';

// core/translate/overlay.js — draws translated blocks over a reader page, the
// web equivalent of Android's TranslationOverlayView: no inpainting, each
// bubble is repainted in its sampled background colour. Optional lettering
// estimates preserve block-level emphasis and project text onto angled planes.
//
// The overlay is an absolutely-positioned sibling of the <img> (its parent —
// .reader.webtoon / .reader-slide — is position:relative), synced to the
// image's layout box with a ResizeObserver. Blocks are placed in % of the
// image's natural size, so panning/scrolling/resizing is free; only the font
// fitting needs recomputing when the displayed size changes.

function textColorFor(bg) {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(bg || '');
  if (!m) return '#111';
  const lum = 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3];
  return lum < 128 ? '#fff' : '#111';
}

function textPlane(block) {
  const quad = block.appearance?.quad;
  if (!Array.isArray(quad) || quad.length !== 4
      || quad.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1)) return null;
  const points = quad.map(p => ({ x: p.x * block.w, y: p.y * block.h }));
  const edge = (a, b) => Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y);
  const width = (edge(0, 1) + edge(3, 2)) / 2, height = (edge(0, 3) + edge(1, 2)) / 2;
  if (width < 8 || height < 8 || !projectiveMatrix(width, height, points)) return null;
  return { points, width, height };
}

export function attachOverlay(img) {
  const parent = img.closest('.reader-slide') || img.parentElement;
  const ov = document.createElement('div');
  ov.className = 'tl-overlay';
  parent.appendChild(ov);

  let blocks = [];
  let texts = null;
  let natW = 1;
  let natH = 1;
  let fittedWidth = -1;

  function sync() {
    if (!img.isConnected) return;
    ov.style.left = img.offsetLeft + 'px';
    ov.style.top = img.offsetTop + 'px';
    ov.style.width = img.offsetWidth + 'px';
    ov.style.height = img.offsetHeight + 'px';
    fitAll();
  }

  const ro = new ResizeObserver(sync);
  ro.observe(img);

  // In webtoon mode the ResizeObserver only fires when THIS image's own box
  // changes; when a sibling page above reflows it shifts our offsetTop without
  // resizing us, so the observer never fires and the bubbles drift. Re-sync on
  // scroll of the webtoon scroll container (throttled to one call per frame)
  // and on window resize.
  const scrollTarget =
    img.closest('.reader.webtoon') || img.closest('.reader') || window;
  let rafPending = 0;
  function onScroll() {
    if (rafPending) return;
    rafPending = requestAnimationFrame(() => {
      rafPending = 0;
      sync();
    });
  }
  scrollTarget.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', sync);

  function place(d, b) {
    d.style.left = (b.x / natW) * 100 + '%';
    d.style.top = (b.y / natH) * 100 + '%';
    d.style.width = (b.w / natW) * 100 + '%';
    d.style.height = (b.h / natH) * 100 + '%';
  }

  // Bubble-interior boxes the worker found for a block (platform.translationBubbleLayout), each
  // inside the page. Lettering may move into one; the erased source text stays where it was.
  function layoutBoxes(b) {
    return (b.layoutBoxes || []).filter(c => [c.x, c.y, c.w, c.h].every(Number.isFinite)
      && c.x >= 0 && c.y >= 0 && c.w > 0 && c.h > 0 && c.x + c.w <= natW && c.y + c.h <= natH);
  }

  function renderBlocks() {
    fittedWidth = -1;
    ov.replaceChildren();
    blocks.forEach((b, i) => {
      const t = texts && texts[i];
      const d = document.createElement('div');
      d.className = 'tl-block' + (t ? '' : ' tl-pending');
      place(d, b);
      if (t) {
        const appearance = b.appearance;
        const validColor = color => /^rgb\(\d{1,3},\s*\d{1,3},\s*\d{1,3}\)$/.test(color || '');
        const bg = validColor(appearance?.background) ? appearance.background : b.bg;
        const plane = textPlane(b);
        const interiors = plane ? [] : layoutBoxes(b);
        // Lettering that may move into a bubble interior erases the source text separately.
        const paint = interiors.length ? document.createElement('div') : d;
        if (interiors.length) {
          paint.className = 'tl-erase';
          paint.style.cssText = 'position:absolute;border-radius:10px;';
          place(paint, b);
          ov.appendChild(paint);
          d.__interiors = interiors;
        }
        paint.style.background = bg;
        // Soft edge in place of Android's BlurMaskFilter.
        paint.style.boxShadow = `0 0 6px 4px ${bg}`;
        d.style.color = validColor(appearance?.color) ? appearance.color : textColorFor(bg);
        if (appearance?.fontWeight === 400 || appearance?.fontWeight === 700) d.style.fontWeight = appearance.fontWeight;
        if (appearance?.fontStyle === 'normal' || appearance?.fontStyle === 'italic') d.style.fontStyle = appearance.fontStyle;
        if (plane) {
          d.__plane = plane;
          d.classList.add('tl-perspective');
          d.style.transformOrigin = '0 0';
          d.style.width = (plane.width / natW) * 100 + '%';
          d.style.height = (plane.height / natH) * 100 + '%';
        }
        d.dir = 'auto'; // any target may be RTL (Arabic, Hebrew, Persian, Urdu…)
        if (interiors.length) {
          d.style.hyphens = 'none';
          const lettering = document.createElement('span');
          lettering.style.cssText = 'display:block;width:100%;';
          // Decorative separators are natural phrase breaks, not new hyphens. Text nodes and
          // <wbr> keep the exact translated textContent.
          for (const part of t.split(/([☆★])/u)) {
            lettering.appendChild(document.createTextNode(part));
            if (/^[☆★]$/u.test(part)) lettering.appendChild(document.createElement('wbr'));
          }
          d.appendChild(lettering);
        } else d.textContent = t;
      }
      d.__block = b;
      ov.appendChild(d);
    });
  }

  // Typeset each block to the largest font that actually fits the bubble in
  // BOTH dimensions. We binary-search on measured overflow instead of guessing
  // from glyph widths, so it's language-agnostic: it copes with space-separated
  // Latin, space-less CJK (Chinese/Japanese/Korean targets, where the old
  // longest-word heuristic collapsed the text to the floor), single short
  // words in huge bubbles, long unbreakable strings, and many-line paragraphs
  // in tiny bubbles — every case converges to the true best fit.
  // `inner` also keeps bubble-interior lettering clear of the box's padding.
  function fits(d, inner = false) {
    const text = inner && d.firstElementChild;
    return d.scrollHeight <= d.clientHeight + 1 && d.scrollWidth <= d.clientWidth + 1
      && (!text || (text.scrollHeight <= d.clientHeight - 4 + 1 && text.scrollWidth <= d.clientWidth - 8 + 1));
  }
  // The largest font that fits lettering placed in `box`, rounded down so rounding cannot overflow.
  function measure(d, box, scale, MIN) {
    place(d, box);
    let lo = MIN, hi = Math.max(MIN, Math.min(64, box.h * scale * 0.92)), best = MIN;
    d.style.overflowWrap = 'normal';
    d.style.fontSize = hi + 'px';
    if (fits(d, true)) best = hi;
    else for (let i = 0; i < 12 && hi - lo > 0.2; i++) {
      const mid = (lo + hi) / 2;
      d.style.fontSize = mid + 'px';
      if (fits(d, true)) { best = mid; lo = mid; } else hi = mid;
    }
    best = Math.floor(best * 10) / 10;
    d.style.fontSize = best + 'px';
    return { box, font: best, fits: fits(d, true) };
  }
  // Typesets a block in its own box (or its perspective plane). Returns the font and whether the
  // text fits, or null when the box is too small to letter.
  function fitOwn(d, b, scale, MIN) {
    if (d.__interiors) place(d, b);
    const plane = d.__plane;
    const boxW = (plane?.width || b.w) * scale;
    const boxH = (plane?.height || b.h) * scale;
    if (boxW < 1 || boxH < 1) return null;
    if (plane) {
      const matrix = projectiveMatrix(boxW, boxH, plane.points.map(p => ({ x: p.x * scale, y: p.y * scale })));
      if (matrix) d.style.transform = cssProjectiveMatrix(matrix);
    }
    // Upper bound: a single line can't exceed the box height; cap keeps very
    // large bubbles from ballooning. Never below the floor.
    const sourceEm = b.appearance?.fontSize;
    const sourceSize = Number.isFinite(sourceEm) && sourceEm > 0 && sourceEm <= 2
      ? sourceEm * b.h * scale : 64;
    const hi0 = Math.max(MIN, Math.min(64, boxH * 0.92, sourceSize));
    let lo = MIN, hi = hi0, best = MIN;
    // Words are unbreakable by default (see .tl-block) so the search shrinks
    // to fit whole words instead of hyphenating them. Reset per pass: a
    // previous fit at a narrower zoom may have turned breaking on.
    d.style.overflowWrap = 'normal';
    d.style.fontSize = hi0 + 'px';
    if (fits(d)) { best = hi0; } // common case: it already fits at the cap
    else {
      for (let i = 0; i < 12 && hi - lo > 0.4; i++) {
        const mid = (lo + hi) / 2;
        d.style.fontSize = mid + 'px';
        if (fits(d)) { best = mid; lo = mid; } else { hi = mid; }
      }
    }
    d.style.fontSize = best.toFixed(1) + 'px';
    // Last resort: a single word wider than the bubble even at the floor
    // (a URL, a long compound). Breaking it is ugly, but silently clipping
    // it to overflow:hidden is worse — the reader would lose the word.
    const fitted = fits(d);
    if (!fitted) d.style.overflowWrap = 'anywhere';
    return { font: Number(best.toFixed(1)), fits: fitted };
  }

  // Letters a block into the bubble interior that takes a clearly larger font than its own box,
  // or else exactly as it would be lettered without interiors: a poor candidate never shrinks text.
  function fitInterior(d, b, scale, MIN) {
    const own = fitOwn(d, b, scale, MIN);
    if (!own) return;
    let chosen = null;
    for (const candidate of d.__interiors) {
      const fit = measure(d, candidate, scale, MIN);
      if (fit.fits && ((!own.fits && fit.font >= own.font) || fit.font > own.font + 0.5) && (!chosen || fit.font > chosen.font)) chosen = fit;
    }
    if (!chosen) { fitOwn(d, b, scale, MIN); return; }
    place(d, chosen.box);
    d.style.fontSize = chosen.font + 'px';
    d.style.overflowWrap = 'normal';
  }

  function fitAll() {
    if (!texts) return;
    const width = ov.clientWidth;
    if (!width || width === fittedWidth) return;
    fittedWidth = width;
    // Scrolling changes the overlay position, not text size. Re-running the
    // font-size binary search on every scroll forced layout for every bubble.
    const scale = width / natW || 1;
    const MIN = 6; // readable floor; smaller than this is clipped by overflow:hidden
    for (const d of ov.children) {
      const b = d.__block;
      if (!b || !d.textContent) continue;
      if (d.__interiors) fitInterior(d, b, scale, MIN);
      else fitOwn(d, b, scale, MIN);
    }
  }

  // Android-style page status pill (top-right of the page): OCR progress
  // counts while bubbles are being read, then "Translating…".
  let pill = null;
  let pillLabel, pillDetail, pillMeter;
  function setProgress(progress) {
    if (!progress) {
      if (pill) { pill.remove(); pill = null; }
      return;
    }
    if (!pill || !pill.isConnected) {
      pill = document.createElement('div');
      pill.className = 'tl-progress';
      pill.setAttribute('role', 'status');
      pillLabel = document.createElement('span');
      pillLabel.className = 'tl-progress-label';
      pillDetail = document.createElement('span');
      pillDetail.className = 'tl-progress-detail';
      pillMeter = document.createElement('progress');
      pillMeter.className = 'tl-progress-meter';
      pillMeter.max = 100;
      pillMeter.setAttribute('aria-label', 'Model download');
      pill.append(pillLabel, pillDetail, pillMeter);
      ov.appendChild(pill);
    }
    pill.dataset.stage = progress.stage;
    pillLabel.textContent = progress.label || (progress.stage === 'refine'
      ? 'Refining with AI…'
      : progress.stage === 'translate'
        ? 'Translating…'
        : (progress.total ? `Reading text ${progress.done}/${progress.total}…` : 'Finding text…'));
    const downloading = progress.stage === 'download';
    pillDetail.hidden = pillMeter.hidden = !downloading;
    if (downloading) {
      const bytes = value => value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.round(value / 1024)} KB`;
      const parts = [];
      if (Number.isFinite(progress.pct)) { pillMeter.value = progress.pct; parts.push(`${progress.pct}%`); }
      else pillMeter.removeAttribute('value');
      if (progress.total > 0) parts.push(`${bytes(progress.loaded || 0)} / ${bytes(progress.total)}`);
      else if (progress.loaded > 0) parts.push(bytes(progress.loaded));
      else parts.push('Connecting…');
      pillDetail.textContent = parts.join(' · ');
    }
  }

  return {
    setProgress,
    setBlocks(b, t, progress) {
      const changed = blocks !== b && (blocks.length || b?.length) || texts !== t;
      blocks = b || [];
      texts = t;
      natW = img.naturalWidth || 1;
      natH = img.naturalHeight || 1;
      if (changed) renderBlocks();
      sync();
      setProgress(progress || null); // engine sends explicit stage/null
    },
    destroy() {
      ro.disconnect();
      scrollTarget.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', sync);
      if (rafPending) cancelAnimationFrame(rafPending);
      ov.remove();
    },
  };
}
