// Extension points for hosts that bundle this frontend. The browser build uses these defaults.
// The Electron desktop resolves this module to nyora-desktop/frontend/platform.js, which exports the
// same names with its own implementations, so shared screens call a hook here instead of the host
// rewriting their source at build time. Add a hook with its browser default; never branch on `id`
// where a hook would do.
export const platform = {
  id: 'web',
  // Runs a user-started write (a download queue control, say) and returns its result. The browser
  // just runs it; the desktop also announces a failure in its service-error banner, then rethrows.
  async mutate(operation) {
    return operation();
  },
  // Opens a source's filter & sort panel: ({ el, btn, modal, api, source, filters, query, onApply })
  // where onApply(filters, query) runs the filtered search. The browser has no panel, so Explore
  // shows no Filter & sort button.
  openSourceFilters: null,
  // Offer the Vertical pages reading mode (a paged reader that snaps top to bottom).
  readerVerticalPages: false,
  // Offer a translation-branch picker on a manga's chapter list when it has several branches.
  chapterBranchPicker: false,
  // The desktop's Reading Room presentation: Sources and Source catalog naming, a searchable source
  // list with a pinned-only filter, two-column Settings with a live appearance preview, chapter
  // search on a manga, a quieter Downloads page and guided empty / error states on Discover.
  readingRoom: false,
  // Library tools: search, source / history / quick filters, more sorts, a Continue reading card
  // and an empty-library welcome. The host supplies the data they need:
  //   { snapshot(), downloads(), subscribeDownloads(listener) -> off, resume({ el, btn, icon, router }),
  //     importComics({ router, toast }) }
  // The browser has none, so its library keeps the Recent / Title sort only.
  libraryTools: null,
};

export default platform;
