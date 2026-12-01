// Extension points for hosts that bundle this frontend. The browser build uses these defaults.
// The Electron desktop resolves this module to nyora-desktop/frontend/platform.js, which exports the
// same names with its own implementations, so shared screens call a hook here instead of the host
// rewriting their source at build time. Add a hook with its browser default; never branch on `id`
// where a hook would do.
export const platform = {
  id: 'web',
  // Browser behaviours a host may turn off. Each is the browser's own default.
  capabilities: {
    // The first-run welcome screen (sign in, continue as guest, restore a backup).
    welcome: true,
    // The "What's new" dialog after an update.
    changelog: true,
    // The install prompt, the service worker and the persistent-storage request.
    pwa: true,
    // One-time background repairs to browser-stored data.
    migrations: true,
    // Continuous cloud sync: a pull at startup, a debounced push and a resync on focus.
    autoSync: true,
    // The phone layout below 761px. false keeps the desktop shell at every window width.
    responsiveShell: true,
    // Settings rows about this browser's storage: storage use and protection, the image and API
    // cache, the server endpoints, Update app, Reset all settings and the keep-offline and
    // save-to-device download options.
    browserStorage: true,
  },
  // Connects a host's own services before any app module evaluates. host.js, a host's entry,
  // awaits it and then starts the app; a rejection shows a Retry screen. The website loads app.js
  // directly, so the browser never calls it.
  async boot() {},
  // Runs once after the app has started routing, with { router, store, toast }: a host wires its
  // own events (native data changes, failed writes) here. null: nothing.
  started: null,
  // The host's application menu: { onNavigate(listener), onCommand(listener) }, each returning an
  // unsubscribe. onNavigate sends a desktop route ('library', 'explore' …), onCommand a palette
  // command id. null: the browser binds the ⌘/Ctrl route shortcuts itself.
  menu: null,
  // Runs a user-started write (a download queue control, say) and returns its result. The browser
  // just runs it; the desktop also announces a failure in its service-error banner, then rethrows.
  async mutate(operation) {
    return operation();
  },
  // Whether mutate reports a failure itself; when it does not, the screen shows the error.
  mutateReportsErrors: false,
  // Settings in its wide layout (categories beside the open section, with a live appearance
  // preview) at every window width. The browser switches to it at 761px.
  readingRoom: false,
  // The document title on Explore and on screens without a title of their own.
  appTitle: 'Nyora — Free Online Manga Reader in Your Browser',
  // The screen a launch with no route opens; null opens Library on wide windows and
  // Discover on phones.
  startRoute: null,
  // Discover links to the crawlable /manga/ catalogue the website serves.
  mangaCatalogue: true,
  // A Join Discord entry in the sidebar's App group.
  discordNav: true,
  // Host wording for text whose browser version would be untrue there, by key. A missing key keeps
  // the browser text: preferencesSyncTip (preferences card), aiRefineInfo and aiEndpointInfo
  // (Settings → Experimental → Translation), noTrackersHint (a manga's Tracking sheet), and in
  // Settings: storagePlace (where data lives, "this browser"), syncSub and syncNote (Cloud Sync),
  // backupSub (Backup & Data), aboutEdition and aboutSummary (About), linkHint (title on About's
  // links); bootFailure and bootRetry (host.js's screen when boot fails).
  copy: {},
  // Ask the translation worker for bubble-interior layout boxes (blocks[i].layoutBoxes) as well as
  // the detected text boxes. The browser overlay letters the detected boxes only, so it skips them.
  translationBubbleLayout: false,
  // Loads a cover or page image: (img, url, headers, onFail). null uses the browser loader in
  // core/ui.js (direct, then through the image proxy).
  applyImage: null,
  // The reading cache's storage and network, as the backend contract in core/reading-pipeline.js
  // describes (open, close, store, has, getList, putList, maintain, usage, clear). The host keeps
  // page images, page lists and covers itself, sizes and expires them itself, and its display URLs
  // need no revoking. null: the browser's IndexedDB cache with fetches direct or through the
  // image proxy.
  readingCache: null,
  // Source access checks for a host that opens a source's website in its own window:
  //   status() -> Promise<entries>    one entry per source that needs attention: { sourceId,
  //                                   phase, verificationId, manual, cookies: { state } }
  //   open(sourceId) -> Promise       opens the website so the reader can pass its check
  //   resume(sourceId, manual, reload) -> Promise
  //                                   retries what failed; reload(sourceId, requests) re-renders
  //                                   the screens those requests belong to
  //   subscribe(listener) -> unsubscribe
  //                                   calls listener when a request or image fails
  //   sourceName(sourceId) -> string
  // With it, Explore shows a Verify source control beside each source and screens show a source
  // access notice (web/desktop/source-status.js). null: neither.
  sourceAccess: null,
  // The host runtime behind Settings → Advanced: { status(), openVerification(sourceId),
  // resetSourceSession(sourceId), openBackupFolder(), sources() }. With it, Advanced shows the
  // host's background tasks and website sessions instead of the browser storage rows. null: none.
  runtime: null,
  // Portable backups: { available, export(), import(mode), reload(), cacheStatus() }. With it,
  // Settings → Backup & Data creates and restores the host's backups; null exports the
  // browser's JSON backup.
  backup: null,
  // A durable local library the host reads itself: { list(), select(kind), open(id) }. With it,
  // Local files lists the host's books; null reads a picked folder in the browser.
  localFiles: null,
  // The largest values Settings → Downloads offers.
  downloadLimits: { maxConcurrent: 5, imageConcurrency: 8, retries: 5 },
  // The project link in Settings → About.
  projectUrl: 'https://github.com/Nyora-Manga/nyora-web',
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
