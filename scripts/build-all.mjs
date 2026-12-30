import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSites, resolveMinisite } from '../server/sites.mjs';
import { writeAllSiteZips } from '../server/zip.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');
const ZIPS_DIR = path.join(ROOT_DIR, 'dist', 'zips');

function runBuild(label, dir) {
  console.log(`\n==> Building ${label} (${path.relative(ROOT_DIR, dir)})`);
  const result = spawnSync('pnpm', ['--dir', dir, 'run', 'build'], {
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

runBuild('marketing app', path.join(ROOT_DIR, 'apps', 'marketing'));

const { sites } = discoverSites(SITES_DIR);
for (const entry of sites) {
  const full = resolveMinisite(SITES_DIR, entry.client, entry.design);
  if (full?.hasBuildScript) {
    runBuild(`minisite ${full.key}`, full.siteDir);
  } else {
    console.log(`\n==> Skipping build for ${entry.key} (${entry.type} site, served directly)`);
  }
}

console.log('\n==> Building design ZIP archives (dist/zips)');
const builtZips = writeAllSiteZips(SITES_DIR, ZIPS_DIR);
for (const zip of builtZips) {
  const kb = (zip.size / 1024).toFixed(1);
  console.log(`  - ${zip.key} -> ${path.relative(ROOT_DIR, zip.zipPath)} (${zip.fileCount} files, ${kb} KB)`);
}

console.log('\nAll apps, minisites, and ZIP archives built successfully.');
