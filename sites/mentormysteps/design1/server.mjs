import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const BLOCKED_TOP_LEVEL = new Set([
  'server.mjs',
  'server.js',
  'site.json',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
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
  if (typeof rawPathname !== 'string' || rawPathname.includes('\0')) {
    return null;
  }
  const cleaned = rawPathname.replace(/^\/+/, '');
  const candidate = path.resolve(ROOT_DIR, cleaned);
  if (candidate !== ROOT_DIR && !candidate.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }

  const relFromRoot = path.relative(ROOT_DIR, candidate);
  const segments = relFromRoot ? relFromRoot.split(path.sep).filter(Boolean) : [];
  if (
    segments.some((seg) => {
      const lower = seg.toLowerCase();
      return (lower.startsWith('.') && lower !== '.well-known') || lower === 'node_modules';
    })
  ) {
    return null;
  }
  if (segments.length > 0) {
    const first = segments[0].toLowerCase();
    if (BLOCKED_TOP_LEVEL.has(first) || first.startsWith('vite.config.')) {
      return null;
    }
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

  pipeline(fs.createReadStream(found.filePath), res, () => {});
});

server.listen(PORT, HOST, () => {
  console.log(`Mentor My Steps (design1) static server listening on http://localhost:${PORT}`);
});
