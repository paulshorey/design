import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverSites, resolveMinisite } from '../server/sites.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');
const SERVER_DIR = path.join(ROOT_DIR, 'server');
const MARKETING_DIR = path.join(ROOT_DIR, 'apps', 'marketing');

const GATEWAY_PORT = Number(process.env.PORT || 3000);
const MARKETING_PORT = Number(process.env.MARKETING_PORT || 5173);
const WATCH_INTERVAL_MS = Number(process.env.WATCH_INTERVAL_MS || 1000);

const PROXIES_FILE = path.join(os.tmpdir(), `noslop-dev-proxies-${process.pid}.json`);

let shuttingDown = false;
let nextPort = MARKETING_PORT + 1;
let gatewayChild = null;
let marketingChild = null;
let installingDeps = false;

/** @type {Map<string, { port: number, url: string, siteDir: string, startedAt: number, child: import('node:child_process').ChildProcess }>} */
const viteMinisites = new Map();
/** @type {Map<string, { retryAfter: number, configSig: string }>} */
const failedMinisites = new Map();

function writeProxiesFile() {
  const map = {};
  for (const [key, entry] of viteMinisites.entries()) {
    map[key] = entry.url;
  }
  const tmpFile = `${PROXIES_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(map, null, 2));
  fs.renameSync(tmpFile, PROXIES_FILE);
}

function getMinisiteConfigSignature(siteDir) {
  const files = ['package.json', 'vite.config.js', 'vite.config.ts', 'vite.config.mjs'];
  return files
    .map((f) => {
      try {
        const s = fs.statSync(path.join(siteDir, f));
        return `${f}:${s.mtimeMs}:${s.size}`;
      } catch {
        return `${f}:missing`;
      }
    })
    .join('|');
}

function spawnChild(name, cmd, args, extraEnv = {}, cwd = ROOT_DIR) {
  const child = spawn(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  child.on('exit', (code, signal) => {
    if (!shuttingDown && signal !== 'SIGTERM' && signal !== 'SIGINT' && code !== 0) {
      console.error(`[${name}] exited with code ${code ?? signal}`);
    }
  });
  return child;
}

function startMarketingVite() {
  marketingChild = spawnChild('marketing', 'pnpm', [
    '--dir',
    MARKETING_DIR,
    'exec',
    'vite',
    '--host',
    '127.0.0.1',
    '--port',
    String(MARKETING_PORT),
  ]);
}

function ensureMinisiteDeps(site) {
  const pkgPath = path.join(site.siteDir, 'package.json');
  const nodeModulesPath = path.join(site.siteDir, 'node_modules');
  if (!fs.existsSync(pkgPath) || fs.existsSync(nodeModulesPath)) {
    return true;
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch {
    return false;
  }

  const hasDeclaredDeps =
    Object.keys(pkg.dependencies || {}).length > 0 ||
    Object.keys(pkg.devDependencies || {}).length > 0;
  if (!hasDeclaredDeps) {
    return true;
  }

  if (installingDeps) return false;

  installingDeps = true;
  try {
    console.log(`\n[dev] Installing workspace dependencies for new Vite minisite ${site.key}...`);
    const result = spawnSync('pnpm', ['install', '--prefer-offline'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: process.env,
    });
    if (result.status !== 0) {
      console.error(`[dev] Failed to install dependencies for ${site.key}`);
      return false;
    }
    return true;
  } finally {
    installingDeps = false;
  }
}

function resolveViteCommand(site, port) {
  const localViteBin = path.join(site.siteDir, 'node_modules', '.bin', 'vite');
  if (fs.existsSync(localViteBin)) {
    return {
      cmd: 'pnpm',
      args: ['--dir', site.siteDir, 'exec', 'vite', '--host', '127.0.0.1', '--port', String(port)],
      cwd: ROOT_DIR,
    };
  }

  // Fallback to the workspace marketing Vite binary so even minimal Vite minisites work
  const fallbackViteBin = path.join(MARKETING_DIR, 'node_modules', '.bin', 'vite');
  if (fs.existsSync(fallbackViteBin)) {
    return {
      cmd: fallbackViteBin,
      args: ['--host', '127.0.0.1', '--port', String(port)],
      cwd: site.siteDir,
    };
  }

  return null;
}

function syncViteMinisites() {
  if (shuttingDown) return;

  const { sites } = discoverSites(SITES_DIR);
  const desired = new Map();

  for (const entry of sites) {
    const full = resolveMinisite(SITES_DIR, entry.client, entry.design);
    if (full && full.type === 'vite' && (full.hasDevScript || full.hasViteConfig)) {
      desired.set(full.key, full);
    }
  }

  let changed = false;

  // Stop removed Vite minisites
  for (const [key, running] of viteMinisites.entries()) {
    if (!desired.has(key)) {
      console.log(`[dev] Stopping removed Vite minisite ${key}`);
      running.child.kill('SIGTERM');
      viteMinisites.delete(key);
      failedMinisites.delete(key);
      changed = true;
    }
  }

  // Prune failure tracking for removed minisites
  for (const key of failedMinisites.keys()) {
    if (!desired.has(key)) failedMinisites.delete(key);
  }

  // Start newly discovered Vite minisites
  for (const [key, full] of desired.entries()) {
    if (viteMinisites.has(key)) continue;

    const configSig = getMinisiteConfigSignature(full.siteDir);
    const failed = failedMinisites.get(key);
    if (failed && failed.configSig === configSig && Date.now() < failed.retryAfter) {
      continue;
    }

    if (!ensureMinisiteDeps(full)) {
      failedMinisites.set(key, { retryAfter: Date.now() + 10000, configSig });
      continue;
    }

    const launch = resolveViteCommand(full, nextPort);
    if (!launch) {
      console.error(`[dev] Could not locate vite binary for ${key}`);
      failedMinisites.set(key, { retryAfter: Date.now() + 10000, configSig });
      continue;
    }

    const port = nextPort++;
    const url = `http://127.0.0.1:${port}`;
    const startedAt = Date.now();
    console.log(`[dev] Starting Vite dev server for ${key} on ${url}`);
    const child = spawnChild(`site:${key}`, launch.cmd, launch.args, {}, launch.cwd);

    child.on('exit', (code, signal) => {
      if (viteMinisites.get(key)?.child === child) {
        viteMinisites.delete(key);
        if (!shuttingDown) {
          if (signal !== 'SIGTERM' && signal !== 'SIGINT' && code !== 0 && Date.now() - startedAt < 5000) {
            failedMinisites.set(key, {
              retryAfter: Date.now() + 10000,
              configSig: getMinisiteConfigSignature(full.siteDir),
            });
          }
          writeProxiesFile();
        }
      }
    });

    failedMinisites.delete(key);
    viteMinisites.set(key, { port, url, siteDir: full.siteDir, startedAt, child });
    changed = true;
  }

  if (changed) {
    writeProxiesFile();
  }
}

function startGateway() {
  gatewayChild = spawnChild('gateway', 'node', [path.join(ROOT_DIR, 'server', 'index.mjs')], {
    PORT: String(GATEWAY_PORT),
    MARKETING_DEV_URL: `http://127.0.0.1:${MARKETING_PORT}`,
    DEV_SITE_PROXIES_FILE: PROXIES_FILE,
  });
}

function snapshotServerFiles() {
  const out = new Map();
  try {
    for (const entry of fs.readdirSync(SERVER_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      const fullPath = path.join(SERVER_DIR, entry.name);
      const stat = fs.statSync(fullPath);
      out.set(entry.name, `${stat.mtimeMs}:${stat.size}`);
    }
  } catch {
    // ignore
  }
  return out;
}

let serverSnapshot = snapshotServerFiles();

function watchServerFiles() {
  if (shuttingDown) return;
  const current = snapshotServerFiles();
  let changed = current.size !== serverSnapshot.size;
  if (!changed) {
    for (const [name, sig] of current.entries()) {
      if (serverSnapshot.get(name) !== sig) {
        changed = true;
        break;
      }
    }
  }
  serverSnapshot = current;

  if (changed && gatewayChild) {
    console.log('\n[dev] server/*.mjs changed — restarting gateway...');
    const oldChild = gatewayChild;
    gatewayChild = null;
    oldChild.once('exit', () => {
      if (!shuttingDown) {
        startGateway();
      }
    });
    oldChild.kill('SIGTERM');
  }
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(watchTimer);

  if (gatewayChild && !gatewayChild.killed) gatewayChild.kill('SIGTERM');
  if (marketingChild && !marketingChild.killed) marketingChild.kill('SIGTERM');
  for (const { child } of viteMinisites.values()) {
    if (!child.killed) child.kill('SIGTERM');
  }

  try {
    fs.rmSync(PROXIES_FILE, { force: true });
    fs.rmSync(`${PROXIES_FILE}.tmp`, { force: true });
  } catch {
    // ignore
  }

  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

writeProxiesFile();
startMarketingVite();
syncViteMinisites();
startGateway();

const watchTimer = setInterval(() => {
  syncViteMinisites();
  watchServerFiles();
}, WATCH_INTERVAL_MS);
