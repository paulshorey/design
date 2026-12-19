import fs from 'node:fs';
import path from 'node:path';
import { isManagedViteDevSite, resolveMinisite } from './sites.mjs';

const ALWAYS_IGNORED_DIRS = new Set(['node_modules', '.git', '.vite']);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);

function isIgnoredFileName(name) {
  return (
    IGNORED_FILES.has(name) ||
    name.endsWith('.swp') ||
    name.endsWith('.swo') ||
    name.endsWith('~')
  );
}

/**
 * Determine whether a directory under sites/ should be ignored during watching or syncing.
 * Always ignores node_modules, .git, and .vite.
 * Ignores <client>/<design>/dist only for Vite minisites (so static sites with root: "dist" are watched).
 */
export function shouldIgnoreSitesDir(rootDir, currentDir, dirName) {
  if (ALWAYS_IGNORED_DIRS.has(dirName)) return true;
  if (dirName === 'dist') {
    const rel = path.relative(rootDir, currentDir).split(path.sep).filter(Boolean);
    if (rel.length === 2) {
      const site = resolveMinisite(rootDir, rel[0], rel[1]);
      if (isManagedViteDevSite(site)) {
        return true;
      }
    }
  }
  return false;
}

function shouldIgnoreEntry(rootDir, currentDir, entry) {
  if (entry.isSymbolicLink()) return true;
  if (entry.isDirectory()) {
    return shouldIgnoreSitesDir(rootDir, currentDir, entry.name);
  }
  if (entry.isFile()) {
    return isIgnoredFileName(entry.name);
  }
  return true;
}

function removeIfIncompatibleType(destPath, expectDirectory) {
  let stat;
  try {
    stat = fs.lstatSync(destPath);
  } catch {
    return;
  }
  if (expectDirectory && !stat.isDirectory()) {
    fs.rmSync(destPath, { force: true });
  } else if (!expectDirectory && (stat.isDirectory() || stat.isSymbolicLink())) {
    fs.rmSync(destPath, { recursive: true, force: true });
  }
}

/**
 * Mirror host-mounted sites/ into container-local sites/, skipping node_modules,
 * .git, .vite, editor swap files, and Vite dist/ directories while preserving
 * legitimate hidden site inputs (.env*, .well-known, etc.) and handling
 * file<->directory replacements safely.
 */
export function syncHostSitesDir(
  hostRoot,
  targetRoot,
  currentHost = hostRoot,
  currentTarget = targetRoot,
) {
  let hostEntries;
  try {
    hostEntries = fs.readdirSync(currentHost, { withFileTypes: true });
  } catch {
    return;
  }

  try {
    removeIfIncompatibleType(currentTarget, true);
    fs.mkdirSync(currentTarget, { recursive: true });
  } catch (err) {
    console.error(`[dev] Failed to prepare mirror directory ${currentTarget}: ${err.message}`);
    return;
  }

  const seenNames = new Set();

  for (const entry of hostEntries) {
    if (shouldIgnoreEntry(hostRoot, currentHost, entry)) continue;

    seenNames.add(entry.name);
    const srcPath = path.join(currentHost, entry.name);
    const destPath = path.join(currentTarget, entry.name);

    if (entry.isDirectory()) {
      try {
        removeIfIncompatibleType(destPath, true);
        syncHostSitesDir(hostRoot, targetRoot, srcPath, destPath);
      } catch (err) {
        console.error(`[dev] Failed to mirror directory ${srcPath}: ${err.message}`);
      }
    } else if (entry.isFile()) {
      try {
        removeIfIncompatibleType(destPath, false);
        const srcStat = fs.statSync(srcPath);
        let shouldCopy = true;
        try {
          const destStat = fs.statSync(destPath);
          if (
            destStat.isFile() &&
            destStat.size === srcStat.size &&
            Math.abs(destStat.mtimeMs - srcStat.mtimeMs) <= 1
          ) {
            shouldCopy = false;
          }
        } catch {
          // destination does not exist yet
        }
        if (shouldCopy) {
          fs.copyFileSync(srcPath, destPath);
          fs.utimesSync(destPath, srcStat.atime, srcStat.mtime);
        }
      } catch {
        // Ignore transient file writes on host
      }
    }
  }

  let targetEntries;
  try {
    targetEntries = fs.readdirSync(currentTarget, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of targetEntries) {
    if (seenNames.has(entry.name)) continue;
    if (entry.isDirectory() && shouldIgnoreSitesDir(hostRoot, currentHost, entry.name)) {
      // Preserve container-owned node_modules / .vite / Vite dist for existing minisites
      continue;
    }
    try {
      fs.rmSync(path.join(currentTarget, entry.name), { recursive: true, force: true });
    } catch {
      // ignore transient cleanup errors
    }
  }
}

function snapshotDir(rootDir, currentDir = rootDir, result = new Map()) {
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    if (shouldIgnoreEntry(rootDir, currentDir, entry)) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      snapshotDir(rootDir, fullPath, result);
    } else if (entry.isFile()) {
      try {
        const stat = fs.statSync(fullPath);
        const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
        result.set(rel, `${stat.mtimeMs}:${stat.size}`);
      } catch {
        // Ignore transient files being written/removed
      }
    }
  }
  return result;
}

function diffSnapshots(prev, next) {
  const changed = [];
  for (const [rel, sig] of next.entries()) {
    if (prev.get(rel) !== sig) {
      changed.push({ rel, kind: prev.has(rel) ? 'modified' : 'added' });
    }
  }
  for (const rel of prev.keys()) {
    if (!next.has(rel)) {
      changed.push({ rel, kind: 'removed' });
    }
  }
  return changed;
}

/**
 * Lightweight polling watcher for sites/<client>/<design>.
 * Polling avoids dropped inotify/FSEvents notifications across Docker bind mounts.
 */
export function createSitesWatcher(sitesDir, { intervalMs = 500, onChange, onPoll } = {}) {
  const safeInterval = Number.isFinite(intervalMs) && intervalMs >= 100 ? intervalMs : 500;
  let previous = snapshotDir(sitesDir);
  let closed = false;

  const timer = setInterval(() => {
    if (closed) return;
    onPoll?.();
    const current = snapshotDir(sitesDir);
    const changes = diffSnapshots(previous, current);
    previous = current;
    if (changes.length === 0) return;

    const touchedSites = new Set();
    let catalogChanged = false;

    for (const { rel, kind } of changes) {
      const parts = rel.split('/');
      if (parts.length >= 2) {
        const siteKey = `${parts[0]}/${parts[1]}`;
        touchedSites.add(siteKey);
        const fileInSite = parts.slice(2).join('/');
        if (
          kind !== 'modified' ||
          fileInSite === 'site.json' ||
          fileInSite === 'index.html' ||
          fileInSite === 'package.json'
        ) {
          catalogChanged = true;
        }
      } else {
        catalogChanged = true;
      }
    }

    onChange?.({
      catalogChanged,
      touchedSites: Array.from(touchedSites),
      changes,
    });
  }, safeInterval);

  timer.unref?.();

  return {
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
