// core/device-storage.js — small values a screen remembers on this device: the
// last source, search history and language, the Discover feed. The browser keeps
// them in localStorage. A host can supply this module with its own storage (the
// desktop keeps search history in its native preferences), so a write may
// return a promise; callers that care return it.

// The value, or null when none is saved. `blocked` is the answer when the browser refuses access
// to its storage, for a caller whose safe default differs from "nothing saved".
export function readLocal(key, blocked = null) {
  try { return localStorage.getItem(key); } catch { return blocked; }
}

export function writeLocal(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode / quota */ }
}

export function removeLocal(key) {
  try { localStorage.removeItem(key); } catch { /* private mode */ }
}
