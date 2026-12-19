import fs from 'node:fs';
import path from 'node:path';

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9_-]*$/i;

function isSafeSegment(value) {
  return typeof value === 'string' && SAFE_SEGMENT.test(value);
}

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function humanizeSlug(slug) {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])(\d)/gi, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Resolve a single minisite at sites/<client>/<design>.
 * Returns null if the directory does not exist or is not a valid minisite.
 */
export function resolveMinisite(sitesDir, client, design) {
  if (!isSafeSegment(client) || !isSafeSegment(design)) {
    return null;
  }

  const siteDir = path.resolve(sitesDir, client, design);
  const expectedBase = path.resolve(sitesDir) + path.sep;
  if (!siteDir.startsWith(expectedBase)) {
    return null;
  }

  let stat;
  try {
    stat = fs.statSync(siteDir);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) {
    return null;
  }

  const meta = readJsonIfExists(path.join(siteDir, 'site.json')) ?? {};
  const pkg = readJsonIfExists(path.join(siteDir, 'package.json'));
  const hasDist = fs.existsSync(path.join(siteDir, 'dist', 'index.html'));
  const hasRootIndex = fs.existsSync(path.join(siteDir, 'index.html'));
  const hasViteConfig =
    fs.existsSync(path.join(siteDir, 'vite.config.js')) ||
    fs.existsSync(path.join(siteDir, 'vite.config.ts')) ||
    fs.existsSync(path.join(siteDir, 'vite.config.mjs'));

  let type = meta.type;
  if (!type) {
    if (meta.target) {
      type = 'proxy';
    } else if (hasViteConfig || (pkg?.scripts?.build && hasDist)) {
      type = 'vite';
    } else if (hasRootIndex) {
      type = 'static';
    } else {
      return null;
    }
  }

  const rootRel = meta.root ?? (type === 'vite' || type === 'spa' ? 'dist' : '.');
  const serveRoot = path.resolve(siteDir, rootRel);
  const spaFallback =
    typeof meta.spaFallback === 'boolean'
      ? meta.spaFallback
      : type === 'vite' || type === 'spa';

  const hasBuiltOutput =
    type === 'proxy' || fs.existsSync(path.join(serveRoot, 'index.html'));

  return {
    key: `${client}/${design}`,
    client,
    design,
    urlPath: `/${client}/${design}/`,
    siteDir,
    serveRoot,
    type,
    spaFallback,
    target: meta.target ?? null,
    stripPrefix: Boolean(meta.stripPrefix),
    hasViteConfig,
    hasBuildScript: Boolean(pkg?.scripts?.build),
    hasDevScript: Boolean(pkg?.scripts?.dev),
    hasBuiltOutput,
    title: meta.title ?? humanizeSlug(design),
    clientName: meta.clientName ?? humanizeSlug(client),
    description:
      meta.description ??
      (type === 'static'
        ? 'Standalone static HTML/CSS/JS minisite.'
        : type === 'proxy'
          ? 'Standalone Node.js proxied web application.'
          : 'Standalone Vite web application.'),
    status: meta.status ?? 'Live',
    tags: Array.isArray(meta.tags) ? meta.tags : [type.toUpperCase()],
  };
}

/**
 * Scan sites/<client>/<design> and return both a flat list of sites
 * and a client-grouped catalog for the marketing site & API.
 */
export function discoverSites(sitesDir) {
  if (!fs.existsSync(sitesDir)) {
    return { clients: [], sites: [] };
  }

  const sites = [];
  const clientMap = new Map();

  const clientEntries = fs
    .readdirSync(sitesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isSafeSegment(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const clientEntry of clientEntries) {
    const clientSlug = clientEntry.name;
    const clientDir = path.join(sitesDir, clientSlug);
    const designEntries = fs
      .readdirSync(clientDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isSafeSegment(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const designEntry of designEntries) {
      const site = resolveMinisite(sitesDir, clientSlug, designEntry.name);
      if (!site) continue;

      const publicSite = {
        key: site.key,
        client: site.client,
        design: site.design,
        urlPath: site.urlPath,
        type: site.type,
        title: site.title,
        clientName: site.clientName,
        description: site.description,
        status: site.status,
        tags: site.tags,
        ready: site.hasBuiltOutput,
      };

      sites.push(publicSite);

      if (!clientMap.has(clientSlug)) {
        clientMap.set(clientSlug, {
          slug: clientSlug,
          name: site.clientName,
          urlPath: `/${clientSlug}`,
          designs: [],
        });
      }
      clientMap.get(clientSlug).designs.push(publicSite);
    }
  }

  return {
    clients: Array.from(clientMap.values()),
    sites,
  };
}
