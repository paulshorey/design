import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSites, resolveMinisite } from '../server/sites.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');

const GATEWAY_PORT = Number(process.env.PORT || 3000);
const MARKETING_PORT = Number(process.env.MARKETING_PORT || 5173);

const children = [];

function spawnManaged(name, cmd, args, extraEnv = {}) {
  const child = spawn(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  child.on('exit', (code, signal) => {
    if (signal !== 'SIGTERM' && signal !== 'SIGINT' && code !== 0) {
      console.error(`[${name}] exited with code ${code ?? signal}`);
    }
  });
  children.push(child);
  return child;
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// 1. Marketing Vite dev server
spawnManaged('marketing', 'pnpm', [
  '--dir',
  path.join(ROOT_DIR, 'apps', 'marketing'),
  'exec',
  'vite',
  '--host',
  '127.0.0.1',
  '--port',
  String(MARKETING_PORT),
]);

// 2. Discover Vite minisites and launch a dev server for each
const { sites } = discoverSites(SITES_DIR);
const devSiteProxies = {};
let nextPort = MARKETING_PORT + 1;

for (const entry of sites) {
  const full = resolveMinisite(SITES_DIR, entry.client, entry.design);
  if (full?.hasDevScript && full.type === 'vite') {
    const port = nextPort++;
    devSiteProxies[full.key] = `http://127.0.0.1:${port}`;
    spawnManaged(`site:${full.key}`, 'pnpm', [
      '--dir',
      full.siteDir,
      'exec',
      'vite',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ]);
  }
}

// 3. Start the Node.js path-based routing gateway on GATEWAY_PORT
spawnManaged('gateway', 'node', [path.join(ROOT_DIR, 'server', 'index.mjs')], {
  PORT: String(GATEWAY_PORT),
  MARKETING_DEV_URL: `http://127.0.0.1:${MARKETING_PORT}`,
  DEV_SITE_PROXIES: JSON.stringify(devSiteProxies),
});
