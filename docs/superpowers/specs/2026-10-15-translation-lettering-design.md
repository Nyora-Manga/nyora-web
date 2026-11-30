# Automatic translated lettering

The reader currently replaces every recognised block with upright, medium-weight
comic lettering. The user requested perspective placement and original emphasis,
and selected automatic approximation rather than manual controls.

Analyse a bounded, downsampled copy of each successfully recognised text crop in
the existing worker. Estimate text direction, a quadrilateral for clear tilted or
tapered text, stroke weight, italic slant, and foreground/background colours.
Keep the existing OCR inputs, model downloads, and machine translation unchanged.
Appearance analysis is optional: ambiguous images, vertical text, and errors keep
the existing readable layout. It must never make translation fail.

Carry appearance metadata alongside each OCR block. Fit translated text in a
local rectangle, then project that rectangle onto the estimated quadrilateral.
Recompute the projection on image resize, without repeating fitting on scroll.
Blocks without metadata retain their existing presentation. Use textContent,
validate geometry, and reject folded/degenerate shapes.

This is block-level approximation, not font identification or word alignment.
Mixed emphasis within a source sentence cannot be transferred exactly by the
current OCR and plain-text translator. No new models or external services.

Validate projective geometry mathematically, analyse synthetic and browser-rendered
lettering, check layout and overflow in Chrome/WebKit, and run real OCR/translation
after integration. Preserve the compressed-download regression test.
