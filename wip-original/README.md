# Desktop vendor/web work in progress

These 20 files are the uncommitted edits that were in `nyora-desktop/vendor/web/web/`, copied byte for
byte. `vendor/web` is now an exact `git archive` of a nyora-web commit, so the work moved here.

The same edits are also applied to `web/` on this branch with a three-way merge onto main. Seven files
conflict with main's newer changes and carry conflict markers:

| File | Conflicts |
|---|---|
| web/screens/reader.js | 11 |
| web/core/translate/tl-worker.js | 5 |
| web/core/translate/engine.js | 4 |
| web/app.js | 2 |
| web/screens/settings.js | 1 |
| web/core/store.js | 1 |
| web/screens/reader/page-window.js | 1 |

Resolve them, delete this folder, then merge the branch. The desktop picks the work up with
`nyora-engine vendor-desktop --web origin/main`.
