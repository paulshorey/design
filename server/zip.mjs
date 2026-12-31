import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  canDownloadMinisite,
  discoverSites,
  isBlockedMinisiteSegments,
  isSafeSegment,
  resolveMinisite,
} from './sites.mjs';

const IGNORED_FILES = new Set(['.ds_store', 'thumbs.db']);

const PRECOMPRESSED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.ico',
  '.woff',
  '.woff2',
  '.zip',
  '.gz',
  '.br',
  '.mp4',
  '.webm',
  '.mp3',
  '.ogg',
  '.pdf',
]);

function isIgnoredZipFileName(name) {
  const lower = name.toLowerCase();
  return (
    IGNORED_FILES.has(lower) ||
    lower.endsWith('.swp') ||
    lower.endsWith('.swo') ||
    lower.endsWith('~')
  );
}

function toDosDateTime(mtime) {
  const d =
    mtime instanceof Date && !Number.isNaN(mtime.getTime()) ? mtime : new Date(1980, 0, 1);
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = d.getSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Create a standard PKZIP (v2.0, UTF-8 filenames, UNIX 0644 permissions) buffer
 * from an array of `{ name, data, mtime }` entries using Node's built-in `node:zlib`.
 */
export function createZipBuffer(entries) {
  if (entries.length > 0xffff) {
    throw new Error(`ZIP archive exceeds maximum entry count (${entries.length})`);
  }

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = zlib.crc32(raw) >>> 0;
    const ext = path.extname(entry.name).toLowerCase();

    let method = 0;
    let payload = raw;
    if (raw.length > 0 && !PRECOMPRESSED_EXTENSIONS.has(ext)) {
      const deflated = zlib.deflateRawSync(raw, { level: 6 });
      if (deflated.length < raw.length) {
        method = 8;
        payload = deflated;
      }
    }

    if (offset > 0xffffffff || raw.length > 0xffffffff || payload.length > 0xffffffff) {
      throw new Error(`ZIP archive exceeds standard 32-bit ZIP size limit at ${entry.name}`);
    }

    const { dosTime, dosDate } = toDosDateTime(entry.mtime);

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // version made by: UNIX + 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed: 2.0
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // file comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attributes
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file rw-r--r--
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.length;
  }

  if (offset > 0xffffffff || centralSize > 0xffffffff) {
    throw new Error('ZIP archive exceeds standard 32-bit central directory limit');
  }

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk where central dir starts
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

/**
 * Walk a minisite's serveRoot and collect all public, non-blocked files for zipping,
 * tracking the newest mtime across files and directories so prebuilt zips can be validated.
 */
export function collectSiteZipFiles(site) {
  const rootDir = path.resolve(site.serveRoot);
  const archivePrefix = `${site.client}-${site.design}`;
  const files = [];
  let latestMtimeMs = 0;

  function walk(currentDir, relSegments) {
    let dirStat;
    try {
      dirStat = fs.statSync(currentDir);
    } catch {
      return;
    }
    if (dirStat.mtimeMs > latestMtimeMs) {
      latestMtimeMs = dirStat.mtimeMs;
    }

    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;

      const nextSegments = [...relSegments, entry.name];
      if (isBlockedMinisiteSegments(nextSegments, { blockInternalFiles: true })) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, nextSegments);
      } else if (entry.isFile()) {
        if (isIgnoredZipFileName(entry.name)) continue;
        let stat;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          continue;
        }
        if (stat.mtimeMs > latestMtimeMs) {
          latestMtimeMs = stat.mtimeMs;
        }
        files.push({
          fullPath,
          archivePath: `${archivePrefix}/${nextSegments.join('/')}`,
          mtime: stat.mtime,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }

  walk(rootDir, []);
  files.sort((a, b) => a.archivePath.localeCompare(b.archivePath));
  return { files, latestMtimeMs };
}

export function getSiteZipLatestMtimeMs(site) {
  return collectSiteZipFiles(site).latestMtimeMs;
}

export function createSiteZipBuffer(site) {
  const { files, latestMtimeMs } = collectSiteZipFiles(site);
  const entries = files.map((file) => ({
    name: file.archivePath,
    data: fs.readFileSync(file.fullPath),
    mtime: file.mtime,
  }));
  const buffer = createZipBuffer(entries);
  return {
    buffer,
    fileCount: files.length,
    filename: site.downloadFilename || `${site.client}-${site.design}.zip`,
    latestMtimeMs,
  };
}

export function getPrebuiltZipPath(zipsDir, client, design) {
  if (!isSafeSegment(client) || !isSafeSegment(design)) {
    return null;
  }
  const normalizedBase = path.resolve(zipsDir);
  const candidate = path.resolve(normalizedBase, client, `${design}.zip`);
  if (!candidate.startsWith(normalizedBase + path.sep)) {
    return null;
  }
  return candidate;
}

/**
 * Build `.zip` archives for all downloadable minisites into `zipsDir`.
 */
export function writeAllSiteZips(sitesDir, zipsDir) {
  fs.rmSync(zipsDir, { recursive: true, force: true });
  fs.mkdirSync(zipsDir, { recursive: true });

  const { sites } = discoverSites(sitesDir);
  const written = [];

  for (const entry of sites) {
    const full = resolveMinisite(sitesDir, entry.client, entry.design);
    if (!canDownloadMinisite(full)) continue;

    const { buffer, fileCount, filename } = createSiteZipBuffer(full);
    const outPath = getPrebuiltZipPath(zipsDir, full.client, full.design);
    if (!outPath) continue;

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buffer);
    written.push({
      key: full.key,
      filename,
      zipPath: outPath,
      fileCount,
      size: buffer.length,
    });
  }

  return written;
}
