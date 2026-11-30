// Loaded right after the splash markup, as a file rather than inline so a host with a strict
// script-src can load the same page.
// app.js owns the normal fade-out. If the module never runs (failed load,
// blocked script), say so instead of leaving a silent splash up forever.
setTimeout(function () {
  var s = document.getElementById('splash');
  if (!s || s.classList.contains('splash-hide')) return;
  var bar = s.querySelector('.splash-bar'); if (bar) bar.remove();
  var p = document.createElement('p'); p.className = 'splash-note';
  p.appendChild(document.createTextNode('Nyora is taking longer than usual to start. '));
  var a = document.createElement('a'); a.href = location.href; a.textContent = 'Reload';
  a.onclick = function (e) { e.preventDefault(); location.reload(); };
  p.appendChild(a); s.appendChild(p);
}, 10000);
