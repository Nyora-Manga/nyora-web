import { desktopRouteForShortcut, navigateDesktopRoute } from './desktop-commands.js';
import { mountDesktopShell } from './desktop-shell.js';
import { mountDesktopCommands } from './desktop-palette.js';
import { browserLibrary, browserFiles } from './browser-services.js';
import { toast } from '../core/ui.js';
import { platform } from '../core/platform.js';

// The desktop shell and command palette on wide windows, and the phone drawer below 761px. A host
// without the responsive shell (platform.capabilities.responsiveShell) keeps the desktop shell at
// every width. The drawer is rebuilt when crossing the breakpoint so neither layout leaves dead or
// duplicate links.
const always = { matches: true, addEventListener() {}, removeEventListener() {} };

export function mountBrowserDesktop({ router, store, buildSidebar, syncNav, render }) {
  const media = platform.capabilities.responsiveShell ? matchMedia('(min-width:761px)') : always;
  let unmountShell, unmountCommands;
  function update(event) {
    unmountShell?.(); unmountCommands?.();
    unmountShell = unmountCommands = undefined;
    buildSidebar();
    document.body.classList.remove('nav-open');
    if (media.matches) {
      document.documentElement.dataset.nyoraPlatform = 'desktop';
      unmountCommands = mountDesktopCommands({ router, services: browserLibrary, files: browserFiles, bridge: platform.menu, toast });
      unmountShell = mountDesktopShell({ router, store });
    } else document.documentElement.dataset.nyoraPlatform = 'mobile';
    syncNav(router.current().name);
    if (event) render(router.current());
  }
  function onShortcut(event) {
    if (!media.matches || event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
    if (document.querySelector('[role="dialog"], [role="menu"]') || event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const route = desktopRouteForShortcut(event.key);
    if (route) { event.preventDefault(); navigateDesktopRoute(router, route, document); }
  }
  // A host's application menu owns the route shortcuts; the browser binds them itself.
  const offMenu = platform.menu?.onNavigate?.(route => navigateDesktopRoute(router, route, document));
  if (!platform.menu) document.addEventListener('keydown', onShortcut);
  media.addEventListener('change', update);
  update();
  window.addEventListener('pagehide', () => {
    document.removeEventListener('keydown', onShortcut);
    offMenu?.();
    unmountShell?.(); unmountCommands?.(); media.removeEventListener('change', update);
  }, { once: true });
}
