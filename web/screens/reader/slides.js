// screens/reader/slides.js — which paged-reader slide sits under the track's centre.
//
// Rects come from getBoundingClientRect, which is physical, so this works the same for LTR and
// RTL tracks; a vertical track compares vertical centres instead.

export function nearestSlide(track, slides, vertical) {
  const centre = (rect) => (vertical ? rect.top + rect.height / 2 : rect.left + rect.width / 2);
  let best = 0, distance = Infinity;
  for (const [index, slide] of slides.entries()) {
    const next = Math.abs(centre(slide) - centre(track));
    if (next < distance) { best = index; distance = next; }
  }
  return best;
}
