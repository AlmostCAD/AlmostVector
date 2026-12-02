// Serves dist/ on http://127.0.0.1:<port> (default 8475) for browser tests. node tools/serve.mjs [port]
// e2e/lib.mjs imports serveDist() and asks for port 0 (the system picks a free one).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.map': 'application/json; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
};

/** Starts the static server. Resolves { server, port, url, close() }; `port: 0` takes any free port. */
export function serveDist({ root = path.join(HERE, '..', 'dist'), port = 8475 } = {}) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    let f = null;
    try {
      const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      f = path.join(base, u === '/' ? 'index.html' : u);
    } catch { /* malformed URL: 404 below */ }
    if (!f || (f !== base && !f.startsWith(base + path.sep)) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const p = server.address().port;
      resolve({ server, port: p, url: `http://127.0.0.1:${p}/`, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }) });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || process.env.PORT || 8475);
  const s = await serveDist({ port });
  console.log(`serving ${path.join(HERE, '..', 'dist')} on ${s.url}`);
}
