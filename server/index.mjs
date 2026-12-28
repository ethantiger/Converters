// Serves the built app and the link helper. Only this computer can reach it.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './api.mjs';

const DIST = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'dist');
const PORT = Number(process.env.PORT) || 4173;
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', wasm: 'application/wasm',
  svg: 'image/svg+xml', ttf: 'font/ttf', woff2: 'font/woff2', json: 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    if (await handleApi(req, res)) return;
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = path.join(DIST, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(DIST + path.sep)) throw new Error('outside the app');
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream',
      'content-length': info.size,
      // Built files carry a hash in their name, so they never change.
      'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    createReadStream(file).pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end('Not found');
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try: PORT=4200 npm run serve` : err.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`Converters is running at http://localhost:${PORT}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
