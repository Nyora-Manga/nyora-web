# Automatic translated lettering implementation plan

**Goal:** Approximate source lettering and perspective automatically in Nyora Web.

**Architecture:** Optional bounded pixel analysis in the translation worker adds
`appearance` to recognised blocks. The DOM overlay fits text before applying a
validated projective transform. Existing OCR and translation remain independent.

**Tech stack:** Browser canvas, plain ES modules, CSS matrix3d, Node tests, Playwright.

## Constraints

- No new models, network services, or manual controls.
- Block-level approximation; no claim of exact font or mixed-word emphasis matching.
- Analysis failures retain the existing layout and never pause translation.
- Keep changes separate from model downloading and machine translation.

## Tasks

- [x] Add `tests/translation-lettering.test.mjs`: corner mapping, malformed quads,
  resizing, blank images, rotated glyphs, regular/bold/italic, inverted contrast.
  Run `node --test tests/translation-lettering.test.mjs` before implementation.
- [x] Implement `projectiveMatrix(width, height, quad)`, `projectPoint(h, x, y)`,
  `cssProjectiveMatrix(h)` in `web/core/translate/perspective.js`. Return null for
  invalid geometry, and verify all corners and scaling against known coordinates.
- [x] Implement `analyseLettering(imageData, lang)` in `web/core/translate/lettering.js`.
  Return null for uncertain crops, otherwise `{fontWeight, fontStyle, color,
  background, quad?}` with block-relative, normalised quadrilateral coordinates.
- [x] Validate real browser-rendered fonts and tapered samples before integration.
- [x] In `tl-worker.js`, analyse only accepted OCR blocks through a temporary
  canvas with maximum side 320; release it in finally, catch analysis failures,
  and add `appearance` without altering text. Adapt VM tests for the module import.
- [x] In `overlay.js`, validate normalised geometry, derive local width/height
  from opposing edge lengths, fit text, and apply a scaled matrix on resize.
  Use allowlisted weight/style and textContent, preserve the legacy fallback.
- [x] Add browser checks for fitted tilted/perspective blocks, emphasis,
  RTL text, resizing, invalid metadata, no repeated fitting on scroll, cleanup.
- [x] Run `npm test`, `npm run build`, lettering browser checks in Chrome and
  WebKit, existing translation progress/overlay tests, and real Japanese OCR
  through the built reader. Inspect a screenshot of the result.

## Verification

All 74 unit tests and the production build passed. Chrome and WebKit lettering
checks cover real rendered fonts, tapered text, resizing, fitting, and fallback.
Existing translation progress and overlay checks passed. Live Japanese and
English reader checks downloaded the real models, performed OCR, translated
text, and rendered lettering metadata. The English speech-bubble fixture retains
its tilt and bold italic styling. Isolated captions can still be missed by the
existing detector; this change does not alter OCR detection or recognition.
