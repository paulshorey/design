import fs from 'node:fs';
import path from 'node:path';

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.vite']);

function snapshotDir(rootDir, currentDir = rootDir, result = new Map()) {
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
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
export function createSitesWatcher(sitesDir, { intervalMs = 500, onChange }) {
  let previous = snapshotDir(sitesDir);
  let closed = false;

  const timer = setInterval(() => {
    if (closed) return;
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

    onChange({
      catalogChanged,
      touchedSites: Array.from(touchedSites),
      changes,
    });
  }, intervalMs);

  timer.unref?.();

  return {
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
