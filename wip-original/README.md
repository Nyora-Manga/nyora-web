# Desktop vendor/web work in progress

These 20 files are the uncommitted edits that were in `nyora-desktop/vendor/web/web/`, copied byte for
byte. `vendor/web` is now an exact `git archive` of a nyora-web commit, so the work moved here. They were
made on nyora-web `4936b5a`; diff `wip-original/<file>` against `4936b5a:<file>` to see what each edit adds
(for `page-window.js`, against main's version before `0c32712`).

The same edits are applied to `web/` on this branch on top of main. The conflicts are resolved: `web/`
keeps all of main's behaviour and layers these edits on it, `npm test` and `npm run build` pass, and no
conflict markers remain.

| File | Resolution |
|---|---|
| web/screens/reader.js | Read aloud, speech cache, page fallback and instant scrolling layered on main's async `platform.mutate` writes |
| web/core/translate/tl-worker.js | Main's handlePage with bubble layout, plus the new download/progress code, "Finding text" progress and lettering analysis |
| web/core/translate/engine.js | Main's `bubbleLayout` page message, plus structured model progress, page stages and `ocrOnly` |
| web/app.js | Both shell imports; main's five-tab bar |
| web/screens/settings.js | Main's live preview, then the new Layout row, written through `platform.mutate` |
| web/core/store.js | Main's `prefs-storage.js` import plus `resolveInterfaceLayout` |
| web/screens/reader/page-window.js | Main's failed-page skip first, then the `__pageFallback` attachment check |

Already on main, so nothing was left to merge: `core/ai-scheduler.js`, the colorize engine and worker, most
of the translate engine (cancellation, caches, `clearTranslator`), the three-page reader window, the AI
reload-loop guard, vertical mode, the `darkStyle: 'SOFT'` default and the model-cache size count in Settings.

## Needs your judgement

- **Failed pages in the page window.** Your edit let a failed page's fallback count as attached, so it
  was released to a placeholder once it left the window. Main's `0c32712` keeps a failed image with its
  fallback until it loads, so a host can recover it in place. Main wins: a failed page is never released
  while it is failed. `__pageFallback` now only matters to `release()` and to pages that are not failed.
- **Reload-loop guard.** Your `persistInterruptedAi()` duplicated main's guard. Main's version, which writes
  through `platform.mutate`, is kept and the helper is gone.
- **Read-aloud prefs.** `save` now writes `reader.speech` through `platform.mutate`, fire-and-forget,
  because `read-aloud.js` calls it synchronously. Decide whether it should await or report a failure.
- **Translator status.** As in your edit, a status that carries structured progress no longer toasts, so
  model download progress appears only on the page overlay. "Translation models ready" is now
  "Preparing page…".
- **Not wired up yet** (unchanged from your originals): `web/ios.css` is not linked from any page,
  `core/translate/perspective.js` is not imported anywhere, and the overlay does not read the
  `appearance` that `lettering.js` adds to each block.
- **Settings Layout row** has an empty description.

Once these are settled, delete this folder and merge the branch. The desktop picks the work up with
`nyora-engine vendor-desktop --web origin/main`.
