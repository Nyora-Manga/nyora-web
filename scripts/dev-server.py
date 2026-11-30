#!/usr/bin/env python3
"""Serve the built SPA and a local manga helper at http://127.0.0.1:3000."""
import http.client
import secrets
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'ops' / 'security'))
import catalog_gateway as gateway
from rate_store import RateStore

ORIGIN = 'http://127.0.0.1:3000'
gateway.ORIGIN = ORIGIN
READ_ROUTES = {
    '/health', '/sources/popular', '/sources/latest', '/sources/search',
    '/sources/filters', '/manga/details', '/manga/pages', '/image',
}


class LocalPreview(SimpleHTTPRequestHandler, gateway.Gateway):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / 'dist'), **kwargs)

    def log_message(self, *_):
        pass

    def local_request(self):
        if self.headers.get('Host') != '127.0.0.1:3000':
            self.reply(403, {'error': 'Use ' + ORIGIN})
            return False
        origin = self.headers.get('Origin')
        if (origin and origin != ORIGIN) or self.headers.get('Sec-Fetch-Site') == 'cross-site':
            self.reply(403, {'error': 'Local preview origin required'})
            return False
        # Same-origin GETs omit Origin. The shared ticket gateway expects it.
        if not origin:
            self.headers['Origin'] = ORIGIN
        return True

    def do_POST(self):
        if not self.local_request():
            return
        if self.path != '/api/app/session':
            return self.reply(404, {'error': 'Not found'})
        self.path = '/app/session'
        gateway.Gateway.do_POST(self)

    def do_GET(self):
        if not self.local_request():
            return
        path = urlsplit(self.path).path
        if path == '/env.js':
            body = (ROOT / 'web' / 'env.js').read_text() + '\n' + (
                f'globalThis.NYORA_HELPER_URL = "{ORIGIN}/api";\n'
                'globalThis.NYORA_HELPER_URLS = [globalThis.NYORA_HELPER_URL];\n'
            )
            data = body.encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif path == '/api/sources/catalog':
            self.path = self.path.removeprefix('/api')
            gateway.Gateway.do_GET(self)
        elif path.startswith('/api/'):
            if path.removeprefix('/api') not in READ_ROUTES:
                return self.reply(404, {'error': 'Not found'})
            self.proxy_helper()
        else:
            super().do_GET()

    def do_HEAD(self):
        if self.local_request():
            super().do_HEAD()

    def proxy_helper(self):
        upstream = http.client.HTTPConnection('127.0.0.1', 8788, timeout=75)
        try:
            upstream.request('GET', self.path.removeprefix('/api'), headers={'Origin': ORIGIN})
            response = upstream.getresponse()
        except OSError:
            upstream.close()
            return self.reply(502, {'error': 'Local manga helper is not running on port 8788'})
        try:
            self.send_response(response.status)
            for key in ('Content-Type', 'Content-Length', 'Content-Encoding'):
                value = response.getheader(key)
                if value:
                    self.send_header(key, value)
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            while chunk := response.read(64 * 1024):
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        finally:
            upstream.close()


if __name__ == '__main__':
    if not (ROOT / 'dist' / 'index.html').exists():
        raise SystemExit('Run npm run build first.')
    with tempfile.TemporaryDirectory(prefix='nyora-preview-') as state:
        server = ThreadingHTTPServer(('127.0.0.1', 3000), LocalPreview)
        server.tickets = gateway.Tickets(secrets.token_bytes(32))
        server.rates = RateStore(Path(state) / 'rates.sqlite3')
        server.catalog_lock = threading.Lock()
        server.catalog_expires = 0
        server.catalog = b''
        print(f'Nyora Web: {ORIGIN} → manga helper on 127.0.0.1:8788', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
