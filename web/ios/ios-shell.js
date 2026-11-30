import { el } from '../core/ui.js';

// The full title belongs to the page. A compact title takes its place in the
// floating navigation bar after the page title scrolls out of view.
export function mountIOSHeader({ router, store, metas }) {
  const view = document.getElementById('view');
  const topbar = document.getElementById('topbar');
  const title = el('span', { class: 'ios-route-title', 'aria-hidden': 'true' });
  topbar.append(title);
  const brand = topbar.querySelector('.mobile-brand-text');
  const originalBrand = brand?.textContent;
  function update() {
    const active = document.documentElement.dataset.uiLayout === 'IOS_GLASS';
    const route = router.current().name;
    const routeTitle = route === 'explore' ? 'Sources' : metas[route]?.title || 'Nyora';
    if (title.textContent !== routeTitle) title.textContent = routeTitle;
    topbar.classList.toggle('ios-scrolled', active && view.scrollTop > 48);
    const brandText = active ? 'Nyora' : originalBrand;
    if (brand && brand.textContent !== brandText) brand.textContent = brandText;
  }
  view.addEventListener('scroll', update, { passive: true });
  router.onChange(update);
  store.subscribe(update);
  update();
}
