import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSites, resolveMinisite } from './sites.mjs';
import { proxyHttpRequest, proxyWsUpgrade } from './proxy.mjs';
import { createSitesWatcher } from './watcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const MARKETING_DIST = path.join(ROOT_DIR, 'apps', 'marketing', 'dist');
const SITES_DIR = path.join(ROOT_DIR, 'sites');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MARKETING_DEV_URL = process.env.MARKETING_DEV_URL || '';
const IS_DEV = Boolean(MARKETING_DEV_URL);
const STATIC_DEV_PROXIES = parseJsonEnv(process.env.DEV_SITE_PROXIES);
const DEV_SITE_PROXIES_FILE = process.env.DEV_SITE_PROXIES_FILE || '';

const MARKETING_DEV_PREFIXES = new Set([
  '@vite',
  '@react-refresh',
  '@fs',
  '@id',
  'src',
  'node_modules',
  'assets',
  'public',
  '__vite_ping',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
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
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

let cachedProxyFileMtime = -1;
let cachedFileProxies = {};

function parseJsonEnv(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getDevSiteProxies() {
  if (!DEV_SITE_PROXIES_FILE) {
    return STATIC_DEV_PROXIES;
  }
  try {
    const stat = fs.statSync(DEV_SITE_PROXIES_FILE);
    if (stat.mtimeMs !== cachedProxyFileMtime) {
      cachedFileProxies = JSON.parse(fs.readFileSync(DEV_SITE_PROXIES_FILE, 'utf8'));
      cachedProxyFileMtime = stat.mtimeMs;
    }
    return { ...STATIC_DEV_PROXIES, ...cachedFileProxies };
  } catch {
    return STATIC_DEV_PROXIES;
  }
}

// Dev-only SSE live-reload hub
const sseClients = new Set();

function broadcastDevEvent(payload) {
  if (!IS_DEV || sseClients.size === 0) return;
  const message = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(message);
    } catch {
      sseClients.delete(res);
    }
  }
}

let sitesWatcher = null;
let sseHeartbeat = null;

if (IS_DEV) {
  sitesWatcher = createSitesWatcher(SITES_DIR, {
    intervalMs: Number(process.env.WATCH_INTERVAL_MS || 500),
    onChange({ catalogChanged, touchedSites }) {
      if (catalogChanged) {
        broadcastDevEvent({ type: 'sites-changed', sites: touchedSites });
      }
      for (const siteKey of touchedSites) {
        const [client, design] = siteKey.split('/');
        const site = resolveMinisite(SITES_DIR, client, design);
        if (!site || site.type === 'static') {
          broadcastDevEvent({ type: 'static-changed', siteKey });
        }
      }
    },
  });

  sseHeartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 20000);
  sseHeartbeat.unref?.();
}

function buildStaticLiveReloadSnippet(siteKey) {
  const safeKey = JSON.stringify(siteKey);
  return `\n<script>
(() => {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource('/__noslop_events');
  es.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'static-changed' && msg.siteKey === ${safeKey}) {
        window.location.reload();
      }
    } catch {}
  };
})();
</script>\n`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sendNotFound(res, pathname, parentLink = '/') {
  const escapedPath = escapeHtml(pathname);
  const safeParent = /^\/[a-z0-9_-]*$/i.test(parentLink) ? parentLink : '/';
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>404 — noslop.design</title>
  <style>
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #f5f3ee; color: #111110; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    main { max-width: 520px; border-top: 2px solid #111110; padding-top: 20px; }
    .code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; letter-spacing: 0.12em; color: #d9381e; text-transform: uppercase; }
    h1 { font-size: 2rem; margin: 8px 0 12px; letter-spacing: -0.03em; }
    p { line-height: 1.6; color: #4a4945; }
    code { background: #e8e4dc; padding: 2px 6px; border-radius: 3px; font-size: 0.9em; }
    .links { margin-top: 24px; display: flex; gap: 16px; }
    a { color: #111110; font-weight: 600; text-decoration: none; border-bottom: 1.5px solid #111110; padding-bottom: 2px; }
    a:hover { color: #d9381e; border-color: #d9381e; }
  </style>
</head>
<body>
  <main>
    <div class="code">404 / Not Found</div>
    <h1>No site or asset at this path.</h1>
    <p>Requested <code>${escapedPath}</code>. Level-2 paths map directly to standalone minisites in <code>sites/&lt;client&gt;/&lt;design&gt;/</code>.</p>
    <div class="links">
      ${safeParent !== '/' ? `<a href="${safeParent}">Back to ${escapeHtml(safeParent)}</a>` : ''}
      <a href="/">noslop.design Home</a>
    </div>
  </main>
</body>
</html>`;

  res.writeHead(404, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(html);
}

function getSafeFilePath(rootDir, relativePath) {
  const normalizedRoot = path.resolve(rootDir);
  const cleaned = relativePath.replace(/^\/+/, '');
  const candidate = path.resolve(normalizedRoot, cleaned);
  if (candidate !== normalizedRoot && !candidate.startsWith(normalizedRoot + path.sep)) {
    return null;
  }
  return candidate;
}

function findStaticFile(rootDir, relativePath) {
  const candidate = getSafeFilePath(rootDir, relativePath);
  if (!candidate) return null;

  try {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) {
      return { filePath: candidate, stat };
    }
    if (stat.isDirectory()) {
      const indexFile = path.join(candidate, 'index.html');
      const indexStat = fs.statSync(indexFile);
      if (indexStat.isFile()) {
        return { filePath: indexFile, stat: indexStat };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function streamFile(req, res, filePath, stat, routeLabel, liveReloadSiteKey = '') {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const isHtml = ext === '.html';

  if (IS_DEV && isHtml && liveReloadSiteKey) {
    const rawHtml = fs.readFileSync(filePath, 'utf8');
    const snippet = buildStaticLiveReloadSnippet(liveReloadSiteKey);
    const body = rawHtml.includes('</body>')
      ? rawHtml.replace('</body>', `${snippet}</body>`)
      : `${rawHtml}${snippet}`;
    const buf = Buffer.from(body, 'utf8');
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': buf.length,
      'cache-control': 'no-store',
      'x-noslop-route': routeLabel,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(buf);
    return;
  }

  const isImmutableAsset =
    !isHtml && filePath.includes(`${path.sep}assets${path.sep}`) && !IS_DEV;

  res.writeHead(200, {
    'content-type': contentType,
    'content-length': stat.size,
    'cache-control': isHtml
      ? 'no-cache'
      : isImmutableAsset
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    'x-noslop-route': routeLabel,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(filePath).pipe(res);
}

function isLikelyPageNavigation(req, relPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const lastSegment = relPath.split('/').filter(Boolean).pop() || '';
  if (lastSegment.includes('.')) return false;
  const accept = req.headers.accept || '';
  return !accept || accept.includes('text/html') || accept.includes('*/*');
}

function serveFromDirectory(
  req,
  res,
  rootDir,
  relPath,
  { spaFallback, routeLabel, pathname, parentLink, liveReloadSiteKey = '' },
) {
  const found = findStaticFile(rootDir, relPath);
  if (found) {
    streamFile(req, res, found.filePath, found.stat, routeLabel, liveReloadSiteKey);
    return;
  }

  if (spaFallback && isLikelyPageNavigation(req, relPath)) {
    const indexFound = findStaticFile(rootDir, 'index.html');
    if (indexFound) {
      streamFile(req, res, indexFound.filePath, indexFound.stat, `${routeLabel}:spa`);
      return;
    }
  }

  sendNotFound(res, pathname, parentLink);
}

function decodePathname(rawUrl) {
  const url = new URL(rawUrl || '/', 'http://noslop.local');
  const pathname = decodeURIComponent(url.pathname);
  return { pathname, search: url.search };
}

function handleRequest(req, res) {
  let parsed;
  try {
    parsed = decodePathname(req.url);
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad Request: invalid URL encoding\n');
    return;
  }

  const { pathname, search } = parsed;

  if (IS_DEV && pathname === '/__noslop_events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
    sseClients.add(res);
    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  if (IS_DEV && pathname === '/__noslop_dev_status') {
    sendJson(res, 200, {
      mode: 'development',
      marketingDevUrl: MARKETING_DEV_URL,
      devSiteProxies: getDevSiteProxies(),
      sseClients: sseClients.size,
    });
    return;
  }

  if (pathname === '/healthz') {
    const catalog = discoverSites(SITES_DIR);
    sendJson(res, 200, {
      ok: true,
      mode: IS_DEV ? 'development' : 'production',
      sitesCount: catalog.sites.length,
    });
    return;
  }

  if (pathname === '/api/sites') {
    const catalog = discoverSites(SITES_DIR);
    sendJson(res, 200, {
      domain: 'noslop.design',
      mode: IS_DEV ? 'development' : 'production',
      ...catalog,
    });
    return;
  }

  const segments = pathname.split('/').filter(Boolean);
  const devSiteProxies = IS_DEV ? getDevSiteProxies() : {};

  // Level-2+ paths: check for a standalone minisite at sites/<client>/<design>
  if (segments.length >= 2) {
    const [client, design] = segments;
    const site = resolveMinisite(SITES_DIR, client, design);

    if (site) {
      const prefix = `/${client}/${design}`;

      // Canonical trailing slash redirect so relative assets inside static sites resolve cleanly
      if (pathname === prefix) {
        res.writeHead(302, { location: `${prefix}/${search}` });
        res.end();
        return;
      }

      // Dev-mode Vite HMR proxy for this minisite
      const devTarget = devSiteProxies[site.key];
      if (devTarget) {
        proxyHttpRequest(req, res, devTarget);
        return;
      }

      // Custom Node.js server proxy minisite
      if (site.type === 'proxy' && site.target) {
        proxyHttpRequest(req, res, site.target, {
          stripPrefixPath: site.stripPrefix ? prefix : '',
        });
        return;
      }

      const relPath = pathname.slice(prefix.length) || '/';
      serveFromDirectory(req, res, site.serveRoot, relPath, {
        spaFallback: site.spaFallback,
        routeLabel: `minisite:${site.key}`,
        pathname,
        parentLink: `/${client}`,
        liveReloadSiteKey: site.type === 'static' ? site.key : '',
      });
      return;
    }

    // Not a minisite — allow main marketing app's static assets & Vite dev endpoints
    if (IS_DEV) {
      if (MARKETING_DEV_PREFIXES.has(segments[0])) {
        proxyHttpRequest(req, res, MARKETING_DEV_URL);
        return;
      }
      sendNotFound(res, pathname, `/${segments[0]}`);
      return;
    }

    const marketingAsset = findStaticFile(MARKETING_DIST, pathname);
    if (marketingAsset) {
      streamFile(req, res, marketingAsset.filePath, marketingAsset.stat, 'marketing:asset');
      return;
    }

    sendNotFound(res, pathname, `/${segments[0]}`);
    return;
  }

  // Level-0 ("/") and Level-1 ("/about", "/client1", etc.) -> Main marketing web app
  if (IS_DEV) {
    proxyHttpRequest(req, res, MARKETING_DEV_URL);
    return;
  }

  serveFromDirectory(req, res, MARKETING_DIST, pathname, {
    spaFallback: true,
    routeLabel: 'marketing',
    pathname,
    parentLink: '/',
  });
}

function handleUpgrade(req, socket, head) {
  let parsed;
  try {
    parsed = decodePathname(req.url);
  } catch {
    socket.destroy();
    return;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length >= 2) {
    const key = `${segments[0]}/${segments[1]}`;
    const devSiteProxies = IS_DEV ? getDevSiteProxies() : {};
    const devTarget = devSiteProxies[key];
    if (devTarget) {
      proxyWsUpgrade(req, socket, head, devTarget);
      return;
    }

    const site = resolveMinisite(SITES_DIR, segments[0], segments[1]);
    if (site?.type === 'proxy' && site.target) {
      proxyWsUpgrade(req, socket, head, site.target, {
        stripPrefixPath: site.stripPrefix ? `/${site.key}` : '',
      });
      return;
    }
  }

  if (IS_DEV) {
    proxyWsUpgrade(req, socket, head, MARKETING_DEV_URL);
    return;
  }

  socket.destroy();
}

const server = http.createServer(handleRequest);
server.on('upgrade', handleUpgrade);

function shutdown() {
  sitesWatcher?.close();
  if (sseHeartbeat) clearInterval(sseHeartbeat);
  for (const res of sseClients) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  const catalog = discoverSites(SITES_DIR);
  const mode = IS_DEV
    ? 'DEV (live Vite HMR + auto-watching static & new minisites)'
    : 'PRODUCTION (built dist + static)';
  console.log(`\n  noslop.design gateway running in ${mode}`);
  console.log(`  Local URL:  http://localhost:${PORT}`);
  console.log(`  Marketing:  /  |  /about  |  /<client>`);
  for (const site of catalog.sites) {
    console.log(`  Minisite:   http://localhost:${PORT}${site.urlPath}  [${site.type}] ${site.title}`);
  }
  console.log('');
});
