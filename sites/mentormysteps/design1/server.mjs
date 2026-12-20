import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const BLOCKED_TOP_LEVEL = new Set([
  'server.mjs',
  'server.js',
  'site.json',
  'package.json',
  'readme.md',
  '.gitignore',
  'review',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveSafeFile(rawPathname) {
  const cleaned = rawPathname.replace(/^\/+/, '');
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length > 0) {
    const first = segments[0].toLowerCase();
    if (BLOCKED_TOP_LEVEL.has(first)) return null;
    if (segments.some((s) => s === '.env' || s.toLowerCase().startsWith('.env.') || s === '.git')) {
      return null;
    }
  }

  const candidate = path.resolve(ROOT_DIR, cleaned);
  if (candidate !== ROOT_DIR && !candidate.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }

  try {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) return { filePath: candidate, stat };
    if (stat.isDirectory()) {
      const indexPath = path.join(candidate, 'index.html');
      const indexStat = fs.statSync(indexPath);
      if (indexStat.isFile()) return { filePath: indexPath, stat: indexStat };
    }
  } catch {
    return null;
  }
  return null;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed\n');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad Request\n');
    return;
  }

  const found = resolveSafeFile(pathname);
  if (!found) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not Found\n');
    return;
  }

  const ext = path.extname(found.filePath).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME_TYPES[ext] || 'application/octet-stream',
    'content-length': found.stat.size,
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(found.filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Mentor My Steps (design1) static server listening on http://localhost:${PORT}`);
});
