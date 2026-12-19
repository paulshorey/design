import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSites, resolveMinisite } from '../server/sites.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');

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

console.log('\nAll apps and minisites built successfully.');
