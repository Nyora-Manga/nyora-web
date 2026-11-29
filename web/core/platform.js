// Extension points for hosts that bundle this frontend. The browser build uses these defaults.
// The Electron desktop resolves this module to nyora-desktop/frontend/platform.js, which exports the
// same names with its own implementations, so shared screens call a hook here instead of the host
// rewriting their source at build time. Add a hook with its browser default; never branch on `id`
// where a hook would do.
export const platform = {
  id: 'web',
};

export default platform;
