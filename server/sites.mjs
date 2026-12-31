import fs from 'node:fs';
import path from 'node:path';

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9_-]*$/i;

export const BLOCKED_MINISITE_TOP_LEVEL = new Set([
  'server.mjs',
  'server.js',
  'site.json',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'readme.md',
  '.gitignore',
  'review',
  'archive',
]);

export function isSafeSegment(value) {
  return typeof value === 'string' && SAFE_SEGMENT.test(value);
}

export function isBlockedMinisiteSegments(segments, { blockInternalFiles = true } = {}) {
  if (
    segments.some((seg) => {
      const lower = seg.toLowerCase();
      return (lower.startsWith('.') && lower !== '.well-known') || lower === 'node_modules';
    })
  ) {
    return true;
  }

  if (blockInternalFiles && segments.length > 0) {
    const first = segments[0].toLowerCase();
    if (BLOCKED_MINISITE_TOP_LEVEL.has(first) || first.startsWith('vite.config.')) {
      return true;
    }
  }

  return false;
}

export function canDownloadMinisite(site) {
  return Boolean(site && site.type !== 'proxy' && site.hasBuiltOutput);
}

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readTextIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function parseHandoffMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return null;

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let title = 'Launch Readiness & Client Handoff';
  const intro = [];
  const sections = [];
  let currentSection = null;
  let paragraphLines = [];
  let activeList = null;

  function flushParagraph() {
    if (paragraphLines.length === 0) return;
    const text = paragraphLines.join(' ').trim();
    paragraphLines = [];
    if (!text) return;
    if (currentSection) {
      currentSection.blocks.push({ type: 'paragraph', text });
    } else {
      intro.push(text);
    }
  }

  function flushList() {
    if (!activeList || activeList.items.length === 0) {
      activeList = null;
      return;
    }
    if (currentSection) {
      currentSection.blocks.push(activeList);
    } else {
      for (const item of activeList.items) {
        intro.push(item.text);
      }
    }
    activeList = null;
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const h1Match = rawLine.match(/^#\s+(.+)$/);
    if (h1Match && !currentSection && intro.length === 0 && sections.length === 0) {
      title = h1Match[1].trim();
      continue;
    }

    const h2Match = rawLine.match(/^##\s+(.+)$/);
    if (h2Match) {
      flushParagraph();
      flushList();
      currentSection = { heading: h2Match[1].trim(), blocks: [] };
      sections.push(currentSection);
      continue;
    }

    const h3Match = rawLine.match(/^###\s+(.+)$/);
    if (h3Match) {
      flushParagraph();
      flushList();
      if (!currentSection) {
        currentSection = { heading: h3Match[1].trim(), blocks: [] };
        sections.push(currentSection);
      } else {
        currentSection.blocks.push({ type: 'subheading', text: h3Match[1].trim() });
      }
      continue;
    }

    const nestedBulletMatch = rawLine.match(/^(?:\s{2,}|\t+)[-*]\s+(.+)$/);
    if (nestedBulletMatch && activeList && activeList.items.length > 0) {
      const parentItem = activeList.items[activeList.items.length - 1];
      parentItem.subitems.push(nestedBulletMatch[1].trim());
      continue;
    }

    const bulletMatch = rawLine.match(/^[-*]\s+(.+)$/);
    if (bulletMatch) {
      flushParagraph();
      if (!activeList || activeList.ordered) {
        flushList();
        activeList = { type: 'list', ordered: false, items: [] };
      }
      activeList.items.push({ text: bulletMatch[1].trim(), subitems: [] });
      continue;
    }

    const orderedMatch = rawLine.match(/^\d+\.\s+(.+)$/);
    if (orderedMatch) {
      flushParagraph();
      if (!activeList || !activeList.ordered) {
        flushList();
        activeList = { type: 'list', ordered: true, items: [] };
      }
      activeList.items.push({ text: orderedMatch[1].trim(), subitems: [] });
      continue;
    }

    if (activeList && activeList.items.length > 0 && /^\s{2,}\S/.test(rawLine)) {
      const lastItem = activeList.items[activeList.items.length - 1];
      if (lastItem.subitems.length > 0) {
        lastItem.subitems[lastItem.subitems.length - 1] += ` ${trimmed}`;
      } else {
        lastItem.text += ` ${trimmed}`;
      }
      continue;
    }

    flushList();
    paragraphLines.push(trimmed);
  }

  flushParagraph();
  flushList();

  if (intro.length === 0 && sections.length === 0) return null;

  return { title, intro, sections };
}

function readClientHandoff(clientDir) {
  const raw = readTextIfExists(path.join(clientDir, 'handoff.md'));
  return parseHandoffMarkdown(raw);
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

  const rawMeta = readJsonIfExists(path.join(siteDir, 'site.json'));
  const meta =
    rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta : {};
  const pkg = readJsonIfExists(path.join(siteDir, 'package.json'));
  const hasDist = fs.existsSync(path.join(siteDir, 'dist', 'index.html'));
  const hasRootIndex = fs.existsSync(path.join(siteDir, 'index.html'));
  const hasViteConfig =
    fs.existsSync(path.join(siteDir, 'vite.config.js')) ||
    fs.existsSync(path.join(siteDir, 'vite.config.ts')) ||
    fs.existsSync(path.join(siteDir, 'vite.config.mjs'));

  const validTypes = new Set(['vite', 'static', 'spa', 'proxy']);
  const metaTarget =
    typeof meta.target === 'string' && meta.target.trim() ? meta.target.trim() : null;
  let type =
    typeof meta.type === 'string' && validTypes.has(meta.type) ? meta.type : '';
  if (!type) {
    if (metaTarget) {
      type = 'proxy';
    } else if (hasViteConfig || (pkg?.scripts?.build && hasDist)) {
      type = 'vite';
    } else if (hasRootIndex) {
      type = 'static';
    } else {
      return null;
    }
  }

  const defaultRoot = type === 'vite' || type === 'spa' ? 'dist' : '.';
  const rootRel =
    typeof meta.root === 'string' && meta.root.trim() ? meta.root.trim() : defaultRoot;
  const candidateServeRoot = path.resolve(siteDir, rootRel);
  const serveRoot =
    candidateServeRoot === siteDir || candidateServeRoot.startsWith(siteDir + path.sep)
      ? candidateServeRoot
      : path.resolve(siteDir, defaultRoot);
  const spaFallback =
    typeof meta.spaFallback === 'boolean'
      ? meta.spaFallback
      : type === 'vite' || type === 'spa';

  const hasBuiltOutput =
    type === 'proxy' || fs.existsSync(path.join(serveRoot, 'index.html'));
  const downloadable = type !== 'proxy' && hasBuiltOutput;

  return {
    key: `${client}/${design}`,
    client,
    design,
    urlPath: `/${client}/${design}/`,
    downloadUrl: downloadable ? `/${client}/${design}.zip` : null,
    downloadFilename: downloadable ? `${client}-${design}.zip` : null,
    siteDir,
    serveRoot,
    type,
    spaFallback,
    target: metaTarget,
    stripPrefix: Boolean(meta.stripPrefix),
    hasViteConfig,
    hasBuildScript: Boolean(pkg?.scripts?.build),
    hasDevScript: Boolean(pkg?.scripts?.dev),
    hasBuiltOutput,
    title:
      typeof meta.title === 'string' && meta.title.trim()
        ? meta.title
        : humanizeSlug(design),
    clientName:
      typeof meta.clientName === 'string' && meta.clientName.trim()
        ? meta.clientName
        : humanizeSlug(client),
    description:
      typeof meta.description === 'string'
        ? meta.description
        : type === 'static'
          ? 'Standalone static HTML/CSS/JS minisite.'
          : type === 'proxy'
            ? 'Standalone Node.js proxied web application.'
            : 'Standalone Vite web application.',
    status:
      typeof meta.status === 'string' && meta.status.trim() ? meta.status : 'Live',
    tags: Array.isArray(meta.tags)
      ? meta.tags.map((t) => String(t))
      : [type.toUpperCase()],
  };
}

/**
 * Shared predicate for whether the dev supervisor launches a Vite dev server for a minisite.
 * Build-only sites (e.g. build script + dist/index.html with no vite.config or dev script)
 * rely on their dist/ output and are served statically rather than launched via Vite dev.
 */
export function isManagedViteDevSite(site) {
  return Boolean(site && site.type === 'vite' && (site.hasDevScript || site.hasViteConfig));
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
      let site;
      try {
        site = resolveMinisite(sitesDir, clientSlug, designEntry.name);
      } catch {
        continue;
      }
      if (!site) continue;

      const publicSite = {
        key: site.key,
        client: site.client,
        design: site.design,
        urlPath: site.urlPath,
        downloadUrl: site.downloadUrl,
        downloadFilename: site.downloadFilename,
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
          handoff: readClientHandoff(clientDir),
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
