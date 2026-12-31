import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canDownloadMinisite,
  discoverSites,
  isBlockedMinisiteSegments,
  isManagedViteDevSite,
  resolveMinisite,
} from './sites.mjs';
import {
  createSiteZipBuffer,
  getPrebuiltZipPath,
  getSiteZipLatestMtimeMs,
} from './zip.mjs';
import { proxyHttpRequest, proxyWsUpgrade } from './proxy.mjs';
import { createSitesWatcher } from './watcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const MARKETING_DIST = path.join(ROOT_DIR, 'apps', 'marketing', 'dist');
const SITES_DIR = path.join(ROOT_DIR, 'sites');
const ZIPS_DIR = path.join(ROOT_DIR, 'dist', 'zips');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MARKETING_DEV_URL = process.env.MARKETING_DEV_URL || '';
const DEV_SITE_PROXIES_FILE = process.env.DEV_SITE_PROXIES_FILE || '';
const IS_DEV = Boolean(MARKETING_DEV_URL || DEV_SITE_PROXIES_FILE);
const DEV_BOOT_ID = `${process.pid}-${Date.now()}`;
const STATIC_DEV_PROXIES = normalizeProxyRegistry(parseJsonEnv(process.env.DEV_SITE_PROXIES)).sites;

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
  '.zip': 'application/zip',
};

let cachedProxyFileSig = '';
let cachedFileRegistry = { revision: 0, marketing: null, sites: {} };

function parsePositiveMs(raw, fallback, min = 100) {
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function parseJsonEnv(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function normalizeEntry(value) {
  if (typeof value === 'string' && value) {
    return { status: 'ready', url: value };
  }
  if (value && typeof value === 'object' && typeof value.status === 'string') {
    return {
      status: value.status,
      ...(typeof value.url === 'string' ? { url: value.url } : {}),
      ...(Number.isFinite(value.port) ? { port: value.port } : {}),
      ...(typeof value.message === 'string' ? { message: value.message } : {}),
    };
  }
  return null;
}

function normalizeProxyRegistry(raw) {
  if (!raw || typeof raw !== 'object') {
    return { revision: 0, marketing: null, sites: {} };
  }

  const source =
    raw.sites && typeof raw.sites === 'object' && !Array.isArray(raw.sites) ? raw.sites : raw;
  const revision = Number.isFinite(raw.revision) ? raw.revision : 0;
  const marketing = normalizeEntry(raw.marketing);
  const sites = {};

  for (const [key, value] of Object.entries(source)) {
    const entry = normalizeEntry(value);
    if (entry) {
      sites[key] = entry;
    }
  }

  return { revision, marketing, sites };
}

function getDevProxyRegistry() {
  const fallbackMarketing = MARKETING_DEV_URL ? { status: 'ready', url: MARKETING_DEV_URL } : null;
  if (!DEV_SITE_PROXIES_FILE) {
    return { revision: 0, marketing: fallbackMarketing, sites: { ...STATIC_DEV_PROXIES } };
  }
  try {
    const stat = fs.statSync(DEV_SITE_PROXIES_FILE);
    const sig = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    if (sig !== cachedProxyFileSig) {
      const parsed = JSON.parse(fs.readFileSync(DEV_SITE_PROXIES_FILE, 'utf8'));
      cachedFileRegistry = normalizeProxyRegistry(parsed);
      cachedProxyFileSig = sig;
    }
    return {
      revision: cachedFileRegistry.revision,
      marketing: cachedFileRegistry.marketing || fallbackMarketing,
      sites: { ...STATIC_DEV_PROXIES, ...cachedFileRegistry.sites },
    };
  } catch {
    return { revision: 0, marketing: fallbackMarketing, sites: { ...STATIC_DEV_PROXIES } };
  }
}

function getReadyProxyMap(registrySites) {
  const ready = {};
  for (const [key, entry] of Object.entries(registrySites)) {
    if (entry.status === 'ready' && entry.url) {
      ready[key] = entry.url;
    }
  }
  return ready;
}

// Dev-only SSE live-reload hub and active upgrade socket tracker
const sseClients = new Set();
const activeUpgradeSockets = new Set();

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
const initialRegistry = IS_DEV ? getDevProxyRegistry() : { marketing: null, sites: {} };
let previousProxySites = initialRegistry.sites;
let previousMarketingEntry = initialRegistry.marketing;
const knownSiteTypes = new Map();

if (IS_DEV) {
  try {
    for (const site of discoverSites(SITES_DIR).sites) {
      knownSiteTypes.set(site.key, site.type);
    }
  } catch {
    // ignore initial discovery errors
  }
}

function pollProxyRegistryChanges() {
  try {
    const registry = getDevProxyRegistry();
    const current = registry.sites;
    const allKeys = new Set([...Object.keys(previousProxySites), ...Object.keys(current)]);
    const changedKeys = [];
    const newlyReady = [];

    for (const key of allKeys) {
      const prev = previousProxySites[key];
      const next = current[key];
      const prevSig = prev ? `${prev.status}:${prev.url || ''}:${prev.message || ''}` : '';
      const nextSig = next ? `${next.status}:${next.url || ''}:${next.message || ''}` : '';
      if (prevSig !== nextSig) {
        changedKeys.push(key);
        if (next?.status === 'ready' && (prev?.status !== 'ready' || prev?.url !== next?.url)) {
          newlyReady.push(key);
        }
      }
    }

    const prevM = previousMarketingEntry;
    const nextM = registry.marketing;
    const prevMSig = prevM ? `${prevM.status}:${prevM.url || ''}:${prevM.message || ''}` : '';
    const nextMSig = nextM ? `${nextM.status}:${nextM.url || ''}:${nextM.message || ''}` : '';
    if (prevMSig !== nextMSig && nextM?.status === 'ready' && (prevM?.status !== 'ready' || prevM?.url !== nextM?.url)) {
      newlyReady.push('__marketing__');
    }

    previousProxySites = current;
    previousMarketingEntry = nextM;

    if (changedKeys.length > 0) {
      broadcastDevEvent({ type: 'sites-changed', sites: changedKeys });
    }
    for (const siteKey of newlyReady) {
      broadcastDevEvent({ type: 'site-ready', siteKey });
    }
  } catch (err) {
    console.error(`[gateway] Error polling dev proxy registry: ${err.message}`);
  }
}

if (IS_DEV) {
  sitesWatcher = createSitesWatcher(SITES_DIR, {
    intervalMs: parsePositiveMs(process.env.WATCH_INTERVAL_MS, 500),
    onPoll: pollProxyRegistryChanges,
    onChange({ catalogChanged, touchedSites }) {
      try {
        if (catalogChanged) {
          broadcastDevEvent({ type: 'sites-changed', sites: touchedSites });
        }
        for (const siteKey of touchedSites) {
          const [client, design] = siteKey.split('/');
          const prevType = knownSiteTypes.get(siteKey);
          let site = null;
          try {
            site = resolveMinisite(SITES_DIR, client, design);
          } catch {
            site = null;
          }
          if (site) {
            knownSiteTypes.set(siteKey, site.type);
          } else {
            knownSiteTypes.delete(siteKey);
          }
          // Reload open static tabs on edits, removals, or static -> Vite/proxy mode switches
          if (!site || site.type === 'static' || prevType === 'static') {
            broadcastDevEvent({ type: 'static-changed', siteKey });
          }
        }
      } catch (err) {
        console.error(`[gateway] Error handling sites change: ${err.message}`);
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
  const safeBootId = JSON.stringify(DEV_BOOT_ID);
  return `\n<script>
(() => {
  if (typeof EventSource === 'undefined') return;
  const initialBootId = ${safeBootId};
  const es = new EventSource('/__notslop_events');
  es.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'connected' && msg.bootId && msg.bootId !== initialBootId) {
        window.location.reload();
      } else if (msg.type === 'static-changed' && msg.siteKey === ${safeKey}) {
        window.location.reload();
      }
    } catch {}
  };
})();
</script>\n`;
}

function injectBeforeBodyClose(rawHtml, snippet) {
  const idx = rawHtml.toLowerCase().lastIndexOf('</body>');
  if (idx >= 0) {
    return `${rawHtml.slice(0, idx)}${snippet}${rawHtml.slice(idx)}`;
  }
  return `${rawHtml}${snippet}`;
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

function sendDevSiteStatusPage(req, res, site, devEntry) {
  const status = devEntry?.status || 'starting';
  const isError = status === 'error';
  const heading =
    status === 'installing'
      ? `Installing dependencies for ${site.title}…`
      : isError
        ? `${site.title} failed to start`
        : `Starting Vite dev server for ${site.title}…`;
  const detail =
    devEntry?.message ||
    (status === 'installing'
      ? 'Running workspace dependency installation. This page will reload automatically once Vite is ready.'
      : isError
        ? 'Check the dev server logs and save a fix in package.json or vite.config.js to trigger an automatic retry.'
        : 'Waiting for the Vite dev server to accept connections. This page will reload automatically when ready.');

  const safeKey = JSON.stringify(site.key);
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="only light" />
  <meta name="darkreader-lock" />
  <title>${escapeHtml(heading)} — notslop.design dev</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    :root, html { color-scheme: only light; background: #ffffff; color: #111111; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif; background: #ffffff; color: #111111; display: grid; place-items: center; min-height: 100vh; min-height: 100svh; padding: 32px; -webkit-font-smoothing: antialiased; }
    main { width: 100%; max-width: 540px; min-width: 0; border-top: 2px solid ${isError ? '#b91c1c' : '#d4d4d0'}; padding-top: 24px; }
    .code { font-size: 0.9rem; font-weight: 800; letter-spacing: 0.04em; color: ${isError ? '#b91c1c' : '#111111'}; text-transform: uppercase; }
    h1 { font-weight: 800; font-size: clamp(1.6rem, 4.5vw, 2rem); line-height: 1.08; margin: 12px 0 16px; letter-spacing: -0.04em; overflow-wrap: break-word; }
    p { line-height: 1.55; color: #2b2b29; font-size: 1.05rem; font-weight: 500; overflow-wrap: break-word; }
    code { background: #f2f2ef; padding: 2px 6px; font-size: 0.9em; color: #111111; font-weight: 600; overflow-wrap: anywhere; }
    a { color: #111111; font-weight: 800; letter-spacing: -0.03em; text-decoration: none; border-bottom: 2px solid #111111; padding-bottom: 3px; transition: opacity 160ms ease; }
    a:focus-visible { outline: 2px solid #111111; outline-offset: 5px; }
    @media (hover: hover) and (pointer: fine) { a:hover { opacity: 0.72; } }
    @media (prefers-reduced-motion: reduce) { a { transition: none; } }
  </style>
</head>
<body>
  <main id="dev-status-main">
    <div class="code" id="dev-status-code">DEV / ${escapeHtml(status)}</div>
    <h1 id="dev-status-heading">${escapeHtml(heading)}</h1>
    <p id="dev-status-detail">${escapeHtml(detail)}</p>
    <p>Site: <code>sites/${escapeHtml(site.key)}/</code></p>
    <p><a href="/${escapeHtml(site.client)}">Back to /${escapeHtml(site.client)}</a></p>
  </main>
  <script>
  (() => {
    const siteKey = ${safeKey};
    const siteTitle = ${JSON.stringify(site.title)};
    let reloading = false;

    function updateStatusUi(entry) {
      if (!entry) return;
      const st = entry.status || 'starting';
      const isErr = st === 'error';
      const mainEl = document.getElementById('dev-status-main');
      const codeEl = document.getElementById('dev-status-code');
      const headingEl = document.getElementById('dev-status-heading');
      const detailEl = document.getElementById('dev-status-detail');
      if (mainEl) mainEl.style.borderTopColor = isErr ? '#b91c1c' : '#d4d4d0';
      if (codeEl) {
        codeEl.textContent = 'DEV / ' + st;
        codeEl.style.color = isErr ? '#b91c1c' : '#111111';
      }
      if (headingEl) {
        headingEl.textContent =
          st === 'installing'
            ? 'Installing dependencies for ' + siteTitle + '…'
            : isErr
              ? siteTitle + ' failed to start'
              : 'Starting Vite dev server for ' + siteTitle + '…';
      }
      if (detailEl && entry.message) {
        detailEl.textContent = entry.message;
      }
    }

    async function reconcile() {
      if (reloading) return;
      try {
        const res = await fetch('/__notslop_dev_status', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const entry =
          siteKey === '__marketing__'
            ? data.marketingDev
            : data.devSites && data.devSites[siteKey];
        if (entry && entry.status === 'ready') {
          reloading = true;
          window.location.reload();
          return;
        }
        if (entry) {
          updateStatusUi(entry);
          return;
        }
        if (siteKey === '__marketing__') return;
        // Entry absent from devSites: check whether this minisite switched from Vite to static/proxy
        const catalogRes = await fetch('/api/sites', { cache: 'no-store' });
        if (catalogRes.ok) {
          const catalog = await catalogRes.json();
          const currentSite = (catalog.sites || []).find((s) => s.key === siteKey);
          if (currentSite && currentSite.type !== 'vite') {
            reloading = true;
            window.location.reload();
          }
        }
      } catch {}
    }

    reconcile();
    const poll = setInterval(reconcile, 2000);

    if (typeof EventSource !== 'undefined') {
      const es = new EventSource('/__notslop_events');
      es.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'site-ready' && msg.siteKey === siteKey) {
            reloading = true;
            clearInterval(poll);
            window.location.reload();
          } else if (
            msg.type === 'connected' ||
            (msg.type === 'sites-changed' && (!msg.sites || msg.sites.includes(siteKey)))
          ) {
            reconcile();
          }
        } catch {}
      };
    }
  })();
  </script>
</body>
</html>`;

  const buf = Buffer.from(html, 'utf8');
  res.writeHead(503, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
    'retry-after': '2',
    'x-notslop-route': `dev-status:${site.key}:${status}`,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(buf);
}

function sendNotFound(res, pathname, parentLink = '/') {
  const escapedPath = escapeHtml(pathname);
  const safeParent = /^\/[a-z0-9_-]*$/i.test(parentLink) ? parentLink : '/';
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="only light" />
  <meta name="darkreader-lock" />
  <title>404 — notslop.design</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    :root, html { color-scheme: only light; background: #ffffff; color: #111111; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif; background: #ffffff; color: #111111; display: grid; place-items: center; min-height: 100vh; min-height: 100svh; padding: 32px; -webkit-font-smoothing: antialiased; }
    main { width: 100%; max-width: 480px; min-width: 0; border-top: 2px solid #d4d4d0; padding-top: 24px; }
    .code { font-size: 0.95rem; font-weight: 800; letter-spacing: 0.04em; color: #111111; text-transform: uppercase; }
    h1 { font-weight: 800; font-size: clamp(1.85rem, 5.5vw, 2.5rem); line-height: 1.04; margin: 12px 0 14px; letter-spacing: -0.04em; overflow-wrap: break-word; }
    p { line-height: 1.55; color: #2b2b29; font-size: 1.0625rem; font-weight: 500; margin: 0; overflow-wrap: anywhere; }
    .links { margin-top: 28px; display: flex; flex-wrap: wrap; gap: 16px 28px; font-size: 1.05rem; }
    a { color: #111111; font-weight: 800; letter-spacing: -0.03em; text-decoration: none; border-bottom: 2px solid #111111; padding-bottom: 3px; transition: opacity 160ms ease; }
    a:focus-visible { outline: 2px solid #111111; outline-offset: 5px; }
    @media (hover: hover) and (pointer: fine) { a:hover { opacity: 0.72; } }
    @media (prefers-reduced-motion: reduce) { a { transition: none; } }
  </style>
</head>
<body>
  <main>
    <div class="code">404</div>
    <h1>Not found.</h1>
    <p>${escapedPath}</p>
    <div class="links">
      ${safeParent !== '/' ? `<a href="${safeParent}">Back</a>` : ''}
      <a href="/">notslop.design</a>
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

function getSafeFilePath(rootDir, relativePath, { blockInternalFiles = false } = {}) {
  if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
    return null;
  }

  const normalizedRoot = path.resolve(rootDir);
  const cleaned = relativePath.replace(/^\/+/, '');
  const candidate = path.resolve(normalizedRoot, cleaned);
  if (candidate !== normalizedRoot && !candidate.startsWith(normalizedRoot + path.sep)) {
    return null;
  }

  const relFromRoot = path.relative(normalizedRoot, candidate);
  const segments = relFromRoot ? relFromRoot.split(path.sep).filter(Boolean) : [];

  if (isBlockedMinisiteSegments(segments, { blockInternalFiles })) {
    return null;
  }

  return candidate;
}

function findStaticFile(rootDir, relativePath, options = {}) {
  const candidate = getSafeFilePath(rootDir, relativePath, options);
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

function streamFile(req, res, filePath, stat, routeLabel, liveReloadSiteKey = '', pathname = '/', parentLink = '/') {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const isHtml = ext === '.html';

  if (IS_DEV && isHtml && liveReloadSiteKey) {
    let rawHtml;
    try {
      rawHtml = fs.readFileSync(filePath, 'utf8');
    } catch {
      sendNotFound(res, pathname, parentLink);
      return;
    }
    const snippet = buildStaticLiveReloadSnippet(liveReloadSiteKey);
    const body = injectBeforeBodyClose(rawHtml, snippet);
    const buf = Buffer.from(body, 'utf8');
    res.writeHead(200, {
      'content-type': contentType,
      'content-length': buf.length,
      'cache-control': 'no-store',
      'x-notslop-route': routeLabel,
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
    'x-notslop-route': routeLabel,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      sendNotFound(res, pathname, parentLink);
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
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
  { spaFallback, routeLabel, pathname, parentLink, liveReloadSiteKey = '', blockInternalFiles = false },
) {
  const found = findStaticFile(rootDir, relPath, { blockInternalFiles });
  if (found) {
    streamFile(
      req,
      res,
      found.filePath,
      found.stat,
      routeLabel,
      liveReloadSiteKey,
      pathname,
      parentLink,
    );
    return;
  }

  if (spaFallback && isLikelyPageNavigation(req, relPath)) {
    const indexFound = findStaticFile(rootDir, 'index.html');
    if (indexFound) {
      streamFile(
        req,
        res,
        indexFound.filePath,
        indexFound.stat,
        `${routeLabel}:spa`,
        liveReloadSiteKey,
        pathname,
        parentLink,
      );
      return;
    }
  }

  sendNotFound(res, pathname, parentLink);
}

function serveSiteZip(req, res, site, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, {
      'content-type': 'text/plain; charset=utf-8',
      allow: 'GET, HEAD',
    });
    res.end('Method Not Allowed\n');
    return;
  }

  const filename = site.downloadFilename || `${site.client}-${site.design}.zip`;
  const baseHeaders = {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-notslop-route': `download:${site.key}`,
  };

  if (!IS_DEV) {
    const prebuiltPath = getPrebuiltZipPath(ZIPS_DIR, site.client, site.design);
    if (prebuiltPath) {
      try {
        const zipStat = fs.statSync(prebuiltPath);
        if (zipStat.isFile() && zipStat.mtimeMs >= getSiteZipLatestMtimeMs(site)) {
          res.writeHead(200, {
            ...baseHeaders,
            'content-length': zipStat.size,
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          const stream = fs.createReadStream(prebuiltPath);
          stream.on('error', () => {
            if (!res.headersSent) {
              sendNotFound(res, pathname, `/${site.client}`);
            } else {
              res.destroy();
            }
          });
          stream.pipe(res);
          return;
        }
      } catch {
        // Prebuilt archive missing or unreadable; fall back to on-demand generation
      }
    }
  }

  let archive;
  try {
    archive = createSiteZipBuffer(site);
  } catch (err) {
    console.error(`[gateway] Failed to build ZIP for ${site.key}: ${err.message}`);
    sendNotFound(res, pathname, `/${site.client}`);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'content-length': archive.buffer.length,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(archive.buffer);
}

function decodePathname(rawUrl) {
  const url = new URL(rawUrl || '/', 'http://notslop.local');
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

  if (IS_DEV && pathname === '/__notslop_events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', bootId: DEV_BOOT_ID })}\n\n`);
    sseClients.add(res);
    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  if (IS_DEV && pathname === '/__notslop_dev_status') {
    const registry = getDevProxyRegistry();
    sendJson(res, 200, {
      mode: 'development',
      bootId: DEV_BOOT_ID,
      marketingDevUrl: registry.marketing?.status === 'ready' ? registry.marketing.url || '' : '',
      marketingDev: registry.marketing,
      devSiteProxies: getReadyProxyMap(registry.sites),
      devSites: registry.sites,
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
    if (IS_DEV) {
      const registry = getDevProxyRegistry().sites;
      for (const site of catalog.sites) {
        if (site.type === 'vite') {
          const entry = registry[site.key];
          site.ready = entry?.status === 'ready';
          site.devStatus = entry?.status || 'starting';
          if (entry?.message) {
            site.devMessage = entry.message;
          }
        }
      }
    }
    sendJson(res, 200, {
      domain: 'notslop.design',
      mode: IS_DEV ? 'development' : 'production',
      ...catalog,
    });
    return;
  }

  const segments = pathname.split('/').filter(Boolean);
  const devRegistry = IS_DEV ? getDevProxyRegistry() : { marketing: null, sites: {} };
  const devRegistrySites = devRegistry.sites;
  const marketingDevEntry = devRegistry.marketing;
  const marketingReadyUrl =
    marketingDevEntry?.status === 'ready' && marketingDevEntry.url ? marketingDevEntry.url : '';

  // Level-2+ paths: check for a downloadable ZIP archive or standalone minisite at sites/<client>/<design>
  if (segments.length >= 2) {
    if (segments.length === 2 && segments[1].endsWith('.zip') && !pathname.endsWith('/')) {
      const client = segments[0];
      const design = segments[1].slice(0, -4);
      const zipSite = resolveMinisite(SITES_DIR, client, design);
      if (zipSite && canDownloadMinisite(zipSite)) {
        serveSiteZip(req, res, zipSite, pathname);
        return;
      }
    }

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

      if (IS_DEV) {
        const devEntry = devRegistrySites[site.key];
        if (devEntry?.status === 'ready' && devEntry.url) {
          proxyHttpRequest(req, res, devEntry.url);
          return;
        }
        if (isManagedViteDevSite(site)) {
          sendDevSiteStatusPage(req, res, site, devEntry);
          return;
        }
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
        blockInternalFiles: true,
      });
      return;
    }

    // Not a minisite — allow main marketing app's static assets & Vite dev endpoints
    if (IS_DEV) {
      if (MARKETING_DEV_PREFIXES.has(segments[0])) {
        if (marketingReadyUrl) {
          proxyHttpRequest(req, res, marketingReadyUrl);
        } else {
          sendDevSiteStatusPage(
            req,
            res,
            { key: '__marketing__', title: 'Marketing App', client: '' },
            marketingDevEntry,
          );
        }
        return;
      }
      sendNotFound(res, pathname, `/${segments[0]}`);
      return;
    }

    const marketingAsset = findStaticFile(MARKETING_DIST, pathname);
    if (marketingAsset) {
      streamFile(
        req,
        res,
        marketingAsset.filePath,
        marketingAsset.stat,
        'marketing:asset',
        '',
        pathname,
        `/${segments[0]}`,
      );
      return;
    }

    sendNotFound(res, pathname, `/${segments[0]}`);
    return;
  }

  // Level-0 ("/") and Level-1 ("/about", "/<client>", etc.) -> Main marketing web app
  if (IS_DEV) {
    if (marketingReadyUrl) {
      proxyHttpRequest(req, res, marketingReadyUrl);
    } else {
      sendDevSiteStatusPage(
        req,
        res,
        { key: '__marketing__', title: 'Marketing App', client: '' },
        marketingDevEntry,
      );
    }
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

  if (IS_DEV) {
    activeUpgradeSockets.add(socket);
    socket.once('close', () => {
      activeUpgradeSockets.delete(socket);
    });
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length >= 2) {
    const key = `${segments[0]}/${segments[1]}`;
    const devRegistrySites = IS_DEV ? getDevProxyRegistry().sites : {};
    const devEntry = devRegistrySites[key];
    if (devEntry?.status === 'ready' && devEntry.url) {
      proxyWsUpgrade(req, socket, head, devEntry.url, { closeOnEnd: true });
      return;
    }

    const site = resolveMinisite(SITES_DIR, segments[0], segments[1]);
    if (site?.type === 'proxy' && site.target) {
      proxyWsUpgrade(req, socket, head, site.target, {
        stripPrefixPath: site.stripPrefix ? `/${site.key}` : '',
        closeOnEnd: IS_DEV,
      });
      return;
    }

    if (IS_DEV && site?.type === 'vite') {
      socket.destroy();
      return;
    }
  }

  if (IS_DEV) {
    const devRegistry = getDevProxyRegistry();
    if (devRegistry.marketing?.status === 'ready' && devRegistry.marketing.url) {
      proxyWsUpgrade(req, socket, head, devRegistry.marketing.url, { closeOnEnd: true });
      return;
    }
    socket.destroy();
    return;
  }

  socket.destroy();
}

const server = http.createServer(handleRequest);
server.on('upgrade', handleUpgrade);

if (IS_DEV) {
  let shuttingDown = false;
  function shutdownDev() {
    if (shuttingDown) return;
    shuttingDown = true;

    sitesWatcher?.close();
    if (sseHeartbeat) clearInterval(sseHeartbeat);

    for (const res of sseClients) {
      try {
        res.end();
        res.socket?.destroy();
      } catch {
        // ignore
      }
    }
    sseClients.clear();

    for (const socket of activeUpgradeSockets) {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    }
    activeUpgradeSockets.clear();

    const forceExit = setTimeout(() => process.exit(0), 1000);
    forceExit.unref?.();

    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  }

  process.on('SIGINT', shutdownDev);
  process.on('SIGTERM', shutdownDev);
}

server.listen(PORT, HOST, () => {
  const catalog = discoverSites(SITES_DIR);
  const mode = IS_DEV
    ? 'DEV (live Vite HMR + auto-watching static & new minisites)'
    : 'PRODUCTION (built dist + static)';
  console.log(`\n  notslop.design gateway running in ${mode}`);
  console.log(`  Local URL:  http://localhost:${PORT}`);
  console.log(`  Marketing:  /  |  /about  |  /<client>`);
  for (const site of catalog.sites) {
    console.log(`  Minisite:   http://localhost:${PORT}${site.urlPath}  [${site.type}] ${site.title}`);
  }
  console.log('');
});
