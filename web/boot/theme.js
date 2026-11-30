  (function () {
    var p = {};
    try {
      p = JSON.parse(localStorage.getItem('nyora.prefs') || '{}') || {};
      var a = p.appearance || 'DARK';
      var t = a === 'LIGHT' ? 'LIGHT'
        : a === 'DARK' ? 'DARK'
        : (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'LIGHT' : 'DARK');
      document.documentElement.setAttribute('data-theme', t);
    } catch (e) { document.documentElement.setAttribute('data-theme', 'DARK'); }
    // Keep this pre-paint decision in step with core/interface-layout.js.
    var ios = /iPad|iPhone|iPod/.test(navigator.userAgent || '')
      || (/Mac/.test(navigator.platform || '') && navigator.maxTouchPoints > 1);
    var layout = p.interfaceLayout;
    document.documentElement.setAttribute('data-ui-layout',
      layout === 'IOS_GLASS' || layout === 'STANDARD' ? layout : (ios ? 'IOS_GLASS' : 'STANDARD'));
  })();
