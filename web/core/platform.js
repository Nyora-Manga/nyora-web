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
  // The document title on Explore and on screens without a title of their own.
  appTitle: 'Nyora — Free Online Manga Reader in Your Browser',
  // The screen a launch with no route opens.
  startRoute: 'discover',
  // A Join Discord entry in the sidebar's App group.
  discordNav: true,
  // Host wording for text whose browser version would be untrue there, by key. A missing key keeps
  // the browser text: preferencesSyncTip (preferences card), aiRefineInfo and aiEndpointInfo
  // (Settings → Experimental → Translation), noTrackersHint (a manga's Tracking sheet).
  copy: {},
  // Ask the translation worker for bubble-interior layout boxes (blocks[i].layoutBoxes) as well as
  // the detected text boxes. The browser overlay letters the detected boxes only, so it skips them.
  translationBubbleLayout: false,
  // Loads a cover or page image: (img, url, headers, onFail). null uses the browser loader in
  // core/ui.js (direct, then through the image proxy).
  applyImage: null,
  // A Verify source control for a source or catalogue entry: (source) -> element. Explore shows it
  // beside each source and tells a blocked source to use it. null: no control.
  sourceVerification: null,
  // Load public metadata images (Discover and Suggestions covers and banners) with CORS and no
  // referrer, for a page that is cross-origin isolated. The browser loads them plainly.
  publicImageCors: false,
  // Resume a bookmark only from its exact source, manga and chapter URL. The browser also accepts a
  // legacy chapterId and, with no source, searches for the title.
  exactBookmarks: false,
  // Fill in missing favourite covers and titles from the grid cache and each source's lists.
  favouriteCoverBackfill: true,
  // How many sources a global search queries at once.
  searchConcurrency: 6,
};

export default platform;
