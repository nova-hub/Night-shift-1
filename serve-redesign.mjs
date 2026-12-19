import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = resolve(fileURLToPath(new URL('.', import.meta.url)));
const uiDir = join(__dirname, 'ui');
const apiTarget = new URL(process.env.API_TARGET || 'http://127.0.0.1:4173');
const port = Number(process.env.PORT || 4174);

const MIME = {
  '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml',
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp', '.ico':'image/x-icon'
};

function serveFile(res, file) {
  const ext = extname(file).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(res);
}

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  if (url.pathname.startsWith('/api/')) {
    const opts = {
      hostname: apiTarget.hostname,
      port: apiTarget.port,
      path: url.pathname + url.search,
      method: req.method,
      headers: { ...req.headers, host: apiTarget.host }
    };
    const proxy = httpRequest(opts, (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    proxy.on('error', (e) => {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok:false, error: 'Proxy error: ' + e.message }));
    });
    req.pipe(proxy);
    return;
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const file = resolve(join(uiDir, pathname));
  if (!file.startsWith(uiDir)) { res.writeHead(403); res.end('Forbidden'); return; }
  if (existsSync(file) && statSync(file).isFile()) return serveFile(res, file);
  // SPA fallback
  const index = join(uiDir, 'index.html');
  if (existsSync(index)) return serveFile(res, index);
  res.writeHead(404); res.end('Not found');
});

server.listen(port, '127.0.0.1', () => console.log(`Redesign UI: http://127.0.0.1:${port} (API -> ${apiTarget.origin})`));
