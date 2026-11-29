// core/chapter-branches.js — a manga's translation branches.
//
// A source can list the same chapters once per translation (scanlation group or language); each
// chapter's `branch` names its translation, and chapters without one share the default branch.
// Reading follows one branch: the next chapter, "mark previous read" and read-up-to-here never
// cross into another translation.

export const chapterBranch = (chapter) => chapter?.branch ?? '';

// The chapters in the same branch as `chapterUrl`, or every chapter when it is not listed.
export function chaptersForBranch(chapters, chapterUrl) {
  const current = chapters.find((chapter) => chapter.url === chapterUrl);
  return current ? chapters.filter((chapter) => chapterBranch(chapter) === chapterBranch(current)) : chapters;
}
