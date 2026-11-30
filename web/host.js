// The entry for a host that bundles this frontend with services of its own (the Electron desktop):
// platform.boot() connects them before any app module evaluates, because the store and library
// read the host's data as they load. The website's index.html loads app.js directly; a host
// bundles this file in its place, under the same /app.js name.
import { platform } from './core/platform.js';

// Until boot succeeds, #view offers a retry; the app starts on the first success.
function failed(error, retry) {
  document.getElementById('splash')?.remove();
  const heading = document.createElement('h1');
  heading.textContent = platform.copy.bootFailure || 'Nyora could not start';
  const message = document.createElement('p');
  message.textContent = String(error?.message || error);
  const again = document.createElement('button');
  again.type = 'button';
  again.className = 'btn';
  again.textContent = platform.copy.bootRetry || 'Try again';
  again.addEventListener('click', () => { again.disabled = true; retry(); }, { once: true });
  document.getElementById('view').replaceChildren(heading, message, again);
}

// Without the PWA nothing may offer to install this page as an app.
if (!platform.capabilities.pwa) document.querySelector('link[rel="manifest"]')?.remove();

await new Promise((started) => {
  const attempt = () => platform.boot().then(started, (error) => failed(error, attempt));
  attempt();
});
await import('./app.js');
