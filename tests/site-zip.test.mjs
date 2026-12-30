import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { canDownloadMinisite, resolveMinisite } from '../server/sites.mjs';
import { createSiteZipBuffer, writeAllSiteZips } from '../server/zip.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');

function inspectZipWithPython(zipPath) {
  const script = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f"Corrupt entry: {bad}")
    items = []
    for info in zf.infolist():
        items.append({
            "name": info.filename,
            "size": info.file_size,
            "compress_size": info.compress_size,
            "compress_type": info.compress_type,
        })
    print(json.dumps(items))
`;
  const stdout = execFileSync('python3', ['-c', script, zipPath], { encoding: 'utf8' });
  return JSON.parse(stdout);
}

function readZipEntryWithPython(zipPath, entryName) {
  const script = `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    sys.stdout.buffer.write(zf.read(sys.argv[2]))
`;
  return execFileSync('python3', ['-c', script, zipPath, entryName]);
}

test('mentormysteps design1 (Clean) and design2 (Crest) build valid ZIP archives excluding internal files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notslop-zip-test-'));
  try {
    const written = writeAllSiteZips(SITES_DIR, tmpDir);
    const keys = written.map((item) => item.key).sort();
    assert.ok(keys.includes('mentormysteps/design1'));
    assert.ok(keys.includes('mentormysteps/design2'));

    // Design 1 = Clean Editorial
    const d1Zip = path.join(tmpDir, 'mentormysteps', 'design1.zip');
    const d1Entries = inspectZipWithPython(d1Zip);
    const d1Names = d1Entries.map((e) => e.name);
    assert.ok(d1Names.includes('mentormysteps-design1/index.html'));
    assert.ok(d1Names.includes('mentormysteps-design1/programs.html'));
    assert.ok(d1Names.includes('mentormysteps-design1/styles.css'));
    assert.ok(d1Names.includes('mentormysteps-design1/assets/logo.svg'));
    assert.equal(d1Names.some((n) => /site\.json|server\.mjs|README\.md|\.gitignore|\/review\//i.test(n)), false);

    const d1IndexExtracted = readZipEntryWithPython(d1Zip, 'mentormysteps-design1/index.html');
    const d1IndexSource = fs.readFileSync(path.join(SITES_DIR, 'mentormysteps', 'design1', 'index.html'));
    assert.deepEqual(d1IndexExtracted, d1IndexSource);

    // Design 2 = Crest Editorial
    const d2Zip = path.join(tmpDir, 'mentormysteps', 'design2.zip');
    const d2Entries = inspectZipWithPython(d2Zip);
    const d2Names = d2Entries.map((e) => e.name);
    assert.ok(d2Names.includes('mentormysteps-design2/index.html'));
    assert.ok(d2Names.includes('mentormysteps-design2/donate.html'));
    assert.ok(d2Names.includes('mentormysteps-design2/styles.css'));
    assert.ok(d2Names.includes('mentormysteps-design2/assets/images/logo-color.svg'));
    assert.equal(d2Names.some((n) => /site\.json|server\.mjs|README\.md|\.gitignore|\/review\//i.test(n)), false);

    const d2IndexExtracted = readZipEntryWithPython(d2Zip, 'mentormysteps-design2/index.html');
    const d2IndexSource = fs.readFileSync(path.join(SITES_DIR, 'mentormysteps', 'design2', 'index.html'));
    assert.deepEqual(d2IndexExtracted, d2IndexSource);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ZIP archive builder filters blocked files, OS junk, symlinks, and skips proxy sites', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notslop-zip-fixture-'));
  const sitesDir = path.join(tmpRoot, 'sites');
  const staticDir = path.join(sitesDir, 'acme', 'concept1');
  const proxyDir = path.join(sitesDir, 'acme', 'proxied');
  const zipOut = path.join(tmpRoot, 'acme-concept1.zip');

  try {
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(staticDir, 'review'), { recursive: true });
    fs.mkdirSync(path.join(staticDir, 'archive'), { recursive: true });
    fs.mkdirSync(path.join(staticDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(staticDir, '.well-known'), { recursive: true });
    fs.mkdirSync(proxyDir, { recursive: true });

    const htmlPayload = '<!doctype html><html><body><h1>Acme Concept 1</h1></body></html>\n'.repeat(20);
    fs.writeFileSync(path.join(staticDir, 'index.html'), htmlPayload);
    fs.writeFileSync(path.join(staticDir, 'assets', 'icon.svg'), '<svg></svg>');
    fs.writeFileSync(path.join(staticDir, '.well-known', 'security.txt'), 'Contact: mailto:test@example.com');
    fs.writeFileSync(path.join(staticDir, 'site.json'), JSON.stringify({ type: 'static', title: 'Concept 1' }));
    fs.writeFileSync(path.join(staticDir, 'server.mjs'), 'console.log("secret");');
    fs.writeFileSync(path.join(staticDir, 'README.md'), '# Internal readme');
    fs.writeFileSync(path.join(staticDir, '.gitignore'), 'node_modules\n');
    fs.writeFileSync(path.join(staticDir, '.env'), 'SECRET=123\n');
    fs.writeFileSync(path.join(staticDir, '.DS_Store'), 'junk');
    fs.writeFileSync(path.join(staticDir, 'vite.config.js'), 'export default {};');
    fs.writeFileSync(path.join(staticDir, 'review', 'notes.md'), 'private review');
    fs.writeFileSync(path.join(staticDir, 'archive', 'old.html'), 'old');
    fs.writeFileSync(path.join(staticDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};');
    fs.symlinkSync(path.join(staticDir, '.env'), path.join(staticDir, 'assets', 'leaked-link.txt'));

    fs.writeFileSync(
      path.join(proxyDir, 'site.json'),
      JSON.stringify({ type: 'proxy', target: 'http://127.0.0.1:4999' }),
    );

    const staticSite = resolveMinisite(sitesDir, 'acme', 'concept1');
    const proxySite = resolveMinisite(sitesDir, 'acme', 'proxied');
    assert.equal(canDownloadMinisite(staticSite), true);
    assert.equal(staticSite.downloadUrl, '/acme/concept1.zip');
    assert.equal(canDownloadMinisite(proxySite), false);
    assert.equal(proxySite.downloadUrl, null);

    const { buffer, fileCount, filename } = createSiteZipBuffer(staticSite);
    assert.equal(filename, 'acme-concept1.zip');
    assert.equal(fileCount, 3);
    fs.writeFileSync(zipOut, buffer);

    const entries = inspectZipWithPython(zipOut);
    assert.deepEqual(
      entries.map((e) => e.name),
      [
        'acme-concept1/.well-known/security.txt',
        'acme-concept1/assets/icon.svg',
        'acme-concept1/index.html',
      ],
    );

    const indexInfo = entries.find((e) => e.name === 'acme-concept1/index.html');
    assert.equal(indexInfo.compress_type, 8, 'HTML should be deflate-compressed when smaller');
    assert.ok(indexInfo.compress_size < indexInfo.size);
    assert.equal(readZipEntryWithPython(zipOut, 'acme-concept1/index.html').toString('utf8'), htmlPayload);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
