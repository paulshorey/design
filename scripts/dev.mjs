import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverSites, resolveMinisite } from '../server/sites.mjs';
import { shouldIgnoreSitesDir, syncHostSitesDir } from '../server/watcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');
const SERVER_DIR = path.join(ROOT_DIR, 'server');
const MARKETING_DIR = path.join(ROOT_DIR, 'apps', 'marketing');

function parsePositiveMs(raw, fallback, min = 100) {
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

const GATEWAY_PORT = Number(process.env.PORT || 3000);
const MARKETING_PORT = Number(process.env.MARKETING_PORT || 5173);
const WATCH_INTERVAL_MS = parsePositiveMs(process.env.WATCH_INTERVAL_MS, 500);
const HOST_SITES_DIR = process.env.HOST_SITES_DIR ? path.resolve(process.env.HOST_SITES_DIR) : '';

const PROXIES_FILE = path.join(os.tmpdir(), `noslop-dev-proxies-${process.pid}.json`);

let shuttingDown = false;
let nextPort = MARKETING_PORT + 1;
let proxyRevision = 0;

let marketingChild = null;
let gatewayChild = null;
let gatewayRestarting = false;
let gatewayRestartPending = false;
let activeInstallChild = null;
let installQueue = Promise.resolve();
let syncInProgress = false;

/**
 * Per-minisite supervisor state:
 * status: 'installing' | 'starting' | 'ready' | 'error'
 * @type {Map<string, {
 *   status: 'installing' | 'starting' | 'ready' | 'error',
 *   siteDir: string,
 *   configSig: string,
 *   depSig: string,
 *   port?: number,
 *   url?: string,
 *   child?: import('node:child_process').ChildProcess,
 *   startedAt?: number,
 *   message?: string,
 *   retryAfter?: number,
 * }>}
 */
const siteStates = new Map();

/** @type {Map<string, string>} key -> last verified installed dependency signature */
const installedDepSignatures = new Map();

function writeProxiesFile() {
  const sites = {};
  for (const [key, entry] of siteStates.entries()) {
    sites[key] = {
      status: entry.status,
      ...(entry.url ? { url: entry.url } : {}),
      ...(Number.isFinite(entry.port) ? { port: entry.port } : {}),
      ...(entry.message ? { message: entry.message } : {}),
    };
  }
  const payload = { revision: ++proxyRevision, sites };
  const tmpFile = `${PROXIES_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2));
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

function readPackageJson(siteDir) {
  const pkgPath = path.join(siteDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return { exists: false, valid: true, pkg: null };
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (!pkg || typeof pkg !== 'object') {
      return { exists: true, valid: false, pkg: null };
    }
    return { exists: true, valid: true, pkg };
  } catch {
    return { exists: true, valid: false, pkg: null };
  }
}

function sortRecord(obj) {
  if (!obj || typeof obj !== 'object') return {};
  return Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map((k) => [k, obj[k]]),
  );
}

function getDepsSignature(pkg) {
  if (!pkg) return '';
  return JSON.stringify({
    dependencies: sortRecord(pkg.dependencies),
    devDependencies: sortRecord(pkg.devDependencies),
    optionalDependencies: sortRecord(pkg.optionalDependencies),
    peerDependencies: sortRecord(pkg.peerDependencies),
  });
}

function hasDeclaredDeps(pkg) {
  if (!pkg) return false;
  return (
    Object.keys(pkg.dependencies || {}).length > 0 ||
    Object.keys(pkg.devDependencies || {}).length > 0 ||
    Object.keys(pkg.optionalDependencies || {}).length > 0
  );
}

function areDeclaredDepsPresent(siteDir, pkg) {
  if (!pkg) return true;
  const required = {
    ...(pkg.dependencies || {}),
    ...(pkg.devDependencies || {}),
  };
  for (const depName of Object.keys(required)) {
    const depPath = path.join(siteDir, 'node_modules', ...depName.split('/'));
    if (!fs.existsSync(depPath)) {
      return false;
    }
  }
  return true;
}

function spawnChild(name, cmd, args, extraEnv = {}, cwd = ROOT_DIR) {
  const child = spawn(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  child.on('error', (err) => {
    if (!shuttingDown) {
      console.error(`[${name}] failed to start: ${err.message}`);
    }
  });
  child.on('exit', (code, signal) => {
    if (!shuttingDown && signal !== 'SIGTERM' && signal !== 'SIGINT' && code !== 0) {
      console.error(`[${name}] exited with code ${code ?? signal}`);
    }
  });
  return child;
}

function killChildWithFallback(child, timeoutMs = 2000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }

    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      done();
    }, timeoutMs);
    timer.unref?.();

    child.once('exit', done);
    child.once('error', done);

    try {
      child.kill('SIGTERM');
    } catch {
      done();
    }
  });
}

function startMarketingVite() {
  const localViteBin = path.join(MARKETING_DIR, 'node_modules', '.bin', 'vite');
  if (fs.existsSync(localViteBin)) {
    marketingChild = spawnChild(
      'marketing',
      localViteBin,
      ['--host', '127.0.0.1', '--port', String(MARKETING_PORT), '--strictPort'],
      {},
      MARKETING_DIR,
    );
    return;
  }

  marketingChild = spawnChild('marketing', 'pnpm', [
    '--dir',
    MARKETING_DIR,
    'exec',
    'vite',
    '--host',
    '127.0.0.1',
    '--port',
    String(MARKETING_PORT),
    '--strictPort',
  ]);
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.unref();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function allocateFreePort() {
  const reserved = new Set([GATEWAY_PORT, MARKETING_PORT]);
  for (const state of siteStates.values()) {
    if (Number.isFinite(state.port)) reserved.add(state.port);
  }

  for (let attempts = 0; attempts < 200; attempts++) {
    const candidate = nextPort++;
    if (nextPort > 60000) nextPort = MARKETING_PORT + 1;
    if (reserved.has(candidate)) continue;
    if (await isPortFree(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveViteCommand(site, port) {
  const args = ['--host', '127.0.0.1', '--port', String(port), '--strictPort'];
  const localViteBin = path.join(site.siteDir, 'node_modules', '.bin', 'vite');
  if (fs.existsSync(localViteBin)) {
    return {
      cmd: localViteBin,
      args,
      cwd: site.siteDir,
    };
  }

  // Fallback to the workspace marketing Vite binary so minimal Vite minisites work without local deps
  const fallbackViteBin = path.join(MARKETING_DIR, 'node_modules', '.bin', 'vite');
  if (fs.existsSync(fallbackViteBin)) {
    return {
      cmd: fallbackViteBin,
      args,
      cwd: site.siteDir,
    };
  }

  return null;
}

function probeHttpOnce(port, urlPath) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'GET',
        timeout: 1000,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode || 0);
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(0);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
}

function delay(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

async function waitForViteReady(site, port, child, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shuttingDown) return { ok: false, reason: 'Shutting down' };
    if (child.exitCode !== null || child.signalCode !== null) {
      return {
        ok: false,
        reason: `Vite exited with code ${child.exitCode ?? child.signalCode}`,
      };
    }

    const status = await probeHttpOnce(port, site.urlPath);
    if (status > 0) {
      // Confirm our managed child is still running after probe (guards against EADDRINUSE race)
      if (child.exitCode === null && child.signalCode === null) {
        return { ok: true };
      }
      return {
        ok: false,
        reason: `Vite exited with code ${child.exitCode ?? child.signalCode}`,
      };
    }

    await delay(150);
  }
  return { ok: false, reason: `Timed out waiting for Vite on port ${port}` };
}

function runScopedPnpmInstall(site) {
  return new Promise((resolve) => {
    const relSiteDir = path.relative(ROOT_DIR, site.siteDir).split(path.sep).join('/');
    console.log(`\n[dev] Installing workspace dependencies for Vite minisite ${site.key}...`);
    const child = spawn(
      'pnpm',
      ['install', '--prefer-offline', '--no-lockfile', '--filter', `{./${relSiteDir}}`],
      {
        cwd: ROOT_DIR,
        stdio: 'inherit',
        env: process.env,
      },
    );
    activeInstallChild = child;

    let finished = false;
    const finish = (ok, message = '') => {
      if (finished) return;
      finished = true;
      if (activeInstallChild === child) {
        activeInstallChild = null;
      }
      resolve({ ok, message });
    };

    child.on('error', (err) => finish(false, `pnpm install error: ${err.message}`));
    child.on('exit', (code, signal) => {
      if (code === 0) {
        finish(true);
      } else {
        finish(false, `pnpm install exited with ${code ?? signal}`);
      }
    });
  });
}

async function launchViteForSite(site, configSig, depSig) {
  if (shuttingDown) return;

  const port = await allocateFreePort();
  if (!port) {
    siteStates.set(site.key, {
      status: 'error',
      siteDir: site.siteDir,
      configSig,
      depSig,
      message: 'No free local port available for Vite dev server',
      retryAfter: Date.now() + 10000,
    });
    writeProxiesFile();
    return;
  }

  const launch = resolveViteCommand(site, port);
  if (!launch) {
    console.error(`[dev] Could not locate vite binary for ${site.key}`);
    siteStates.set(site.key, {
      status: 'error',
      siteDir: site.siteDir,
      configSig,
      depSig,
      message: 'Could not locate vite binary',
      retryAfter: Date.now() + 10000,
    });
    writeProxiesFile();
    return;
  }

  const url = `http://127.0.0.1:${port}`;
  const startedAt = Date.now();
  console.log(`[dev] Starting Vite dev server for ${site.key} on ${url}`);
  const child = spawnChild(`site:${site.key}`, launch.cmd, launch.args, {}, launch.cwd);

  const stateEntry = {
    status: 'starting',
    siteDir: site.siteDir,
    configSig,
    depSig,
    port,
    url,
    startedAt,
    child,
    message: 'Starting Vite dev server...',
  };
  siteStates.set(site.key, stateEntry);
  writeProxiesFile();

  child.on('exit', (code, signal) => {
    const current = siteStates.get(site.key);
    if (current?.child !== child) return;

    if (shuttingDown) {
      siteStates.delete(site.key);
      return;
    }

    if (signal === 'SIGTERM' || signal === 'SIGINT') {
      siteStates.delete(site.key);
      writeProxiesFile();
      return;
    }

    const latestConfigSig = getMinisiteConfigSignature(site.siteDir);
    const { pkg } = readPackageJson(site.siteDir);
    const latestDepSig = getDepsSignature(pkg);

    // If startup failed rapidly, invalidate cached dep verification so missing deps trigger reinstall on retry
    if (Date.now() - startedAt < 5000 && pkg && !areDeclaredDepsPresent(site.siteDir, pkg)) {
      installedDepSignatures.delete(site.key);
    }

    siteStates.set(site.key, {
      status: 'error',
      siteDir: site.siteDir,
      configSig: latestConfigSig,
      depSig: latestDepSig,
      message: `Vite dev server exited with code ${code ?? signal}`,
      retryAfter: Date.now() + 10000,
    });
    writeProxiesFile();
  });

  const probe = await waitForViteReady(site, port, child);
  const current = siteStates.get(site.key);
  if (current?.child !== child) return;

  if (probe.ok) {
    current.status = 'ready';
    current.message = undefined;
    console.log(`[dev] Vite dev server ready for ${site.key} on ${url}`);
    writeProxiesFile();
  } else {
    console.error(`[dev] Vite dev server failed readiness for ${site.key}: ${probe.reason}`);
    await killChildWithFallback(child, 1000);
    if (siteStates.get(site.key)?.child === child) {
      siteStates.set(site.key, {
        status: 'error',
        siteDir: site.siteDir,
        configSig: getMinisiteConfigSignature(site.siteDir),
        depSig,
        message: probe.reason,
        retryAfter: Date.now() + 10000,
      });
      writeProxiesFile();
    }
  }
}

function enqueueSiteInstallAndLaunch(site, configSig, depSig) {
  siteStates.set(site.key, {
    status: 'installing',
    siteDir: site.siteDir,
    configSig,
    depSig,
    message: 'Installing workspace dependencies...',
  });
  writeProxiesFile();

  installQueue = installQueue.then(async () => {
    if (shuttingDown) return;

    const current = siteStates.get(site.key);
    if (!current || current.status !== 'installing') return;

    const latestSite = resolveMinisite(SITES_DIR, site.client, site.design);
    if (!latestSite || latestSite.type !== 'vite') {
      siteStates.delete(site.key);
      writeProxiesFile();
      return;
    }

    const latestPkgInfo = readPackageJson(latestSite.siteDir);
    if (!latestPkgInfo.valid) {
      siteStates.set(site.key, {
        status: 'error',
        siteDir: latestSite.siteDir,
        configSig: getMinisiteConfigSignature(latestSite.siteDir),
        depSig: '',
        message: 'Invalid package.json',
        retryAfter: Date.now() + 10000,
      });
      writeProxiesFile();
      return;
    }

    const latestDepSig = getDepsSignature(latestPkgInfo.pkg);
    const latestConfigSig = getMinisiteConfigSignature(latestSite.siteDir);
    const result = await runScopedPnpmInstall(latestSite);

    if (shuttingDown) return;
    if (siteStates.get(site.key)?.status !== 'installing') return;

    const verifyPkgInfo = readPackageJson(latestSite.siteDir);
    const verifiedDepSig = verifyPkgInfo.valid ? getDepsSignature(verifyPkgInfo.pkg) : '';
    const depsChangedMidInstall = verifyPkgInfo.valid && verifiedDepSig !== latestDepSig;
    const depsOk =
      result.ok &&
      verifyPkgInfo.valid &&
      !depsChangedMidInstall &&
      areDeclaredDepsPresent(latestSite.siteDir, verifyPkgInfo.pkg);

    if (!depsOk) {
      installedDepSignatures.delete(site.key);
      if (depsChangedMidInstall) {
        // package.json changed while installing; re-run immediately on the next tick
        siteStates.delete(site.key);
        writeProxiesFile();
        return;
      }
      siteStates.set(site.key, {
        status: 'error',
        siteDir: latestSite.siteDir,
        configSig: getMinisiteConfigSignature(latestSite.siteDir),
        depSig: latestDepSig,
        message: result.message || 'Dependency installation incomplete',
        retryAfter: Date.now() + 10000,
      });
      writeProxiesFile();
      return;
    }

    installedDepSignatures.set(site.key, verifiedDepSig);
    await launchViteForSite(latestSite, getMinisiteConfigSignature(latestSite.siteDir), verifiedDepSig);
  });
}

function seedInstalledDepSignatures() {
  const { sites } = discoverSites(SITES_DIR);
  for (const entry of sites) {
    const full = resolveMinisite(SITES_DIR, entry.client, entry.design);
    if (!full || full.type !== 'vite') continue;
    const { valid, pkg } = readPackageJson(full.siteDir);
    if (valid && pkg && areDeclaredDepsPresent(full.siteDir, pkg)) {
      installedDepSignatures.set(full.key, getDepsSignature(pkg));
    }
  }
}

async function syncViteMinisites() {
  if (shuttingDown || syncInProgress) return;
  syncInProgress = true;

  try {
    const { sites } = discoverSites(SITES_DIR);
    const desired = new Map();

    for (const entry of sites) {
      const full = resolveMinisite(SITES_DIR, entry.client, entry.design);
      if (full && full.type === 'vite' && (full.hasDevScript || full.hasViteConfig)) {
        desired.set(full.key, full);
      }
    }

    let removedAny = false;

    // Stop removed Vite minisites
    for (const [key, state] of Array.from(siteStates.entries())) {
      if (!desired.has(key)) {
        console.log(`[dev] Stopping removed Vite minisite ${key}`);
        siteStates.delete(key);
        installedDepSignatures.delete(key);
        removedAny = true;
        if (state.child) {
          await killChildWithFallback(state.child, 1500);
        }
      }
    }
    if (removedAny) {
      writeProxiesFile();
    }

    // Start newly discovered Vite minisites or react to dependency/config changes
    for (const [key, full] of desired.entries()) {
      if (shuttingDown) break;

      const configSig = getMinisiteConfigSignature(full.siteDir);
      const pkgInfo = readPackageJson(full.siteDir);
      const existing = siteStates.get(key);

      if (!pkgInfo.valid) {
        if (!existing || existing.status !== 'error' || existing.configSig !== configSig) {
          if (existing?.child) {
            await killChildWithFallback(existing.child, 1500);
          }
          siteStates.set(key, {
            status: 'error',
            siteDir: full.siteDir,
            configSig,
            depSig: '',
            message: 'Invalid package.json (waiting for fix)',
            retryAfter: Date.now() + 10000,
          });
          writeProxiesFile();
        }
        continue;
      }

      const depSig = getDepsSignature(pkgInfo.pkg);
      const needsInstall =
        hasDeclaredDeps(pkgInfo.pkg) &&
        (installedDepSignatures.get(key) !== depSig ||
          !areDeclaredDepsPresent(full.siteDir, pkgInfo.pkg));

      if (existing) {
        if (existing.status === 'installing' || existing.status === 'starting') {
          continue;
        }

        if (existing.status === 'ready') {
          if (needsInstall) {
            console.log(`[dev] Dependencies changed for ${key} — reinstalling and restarting Vite...`);
            siteStates.delete(key);
            await killChildWithFallback(existing.child, 1500);
            enqueueSiteInstallAndLaunch(full, configSig, depSig);
          }
          continue;
        }

        if (existing.status === 'error') {
          if (existing.configSig === configSig && Date.now() < (existing.retryAfter || 0)) {
            continue;
          }
          siteStates.delete(key);
        }
      }

      if (needsInstall) {
        enqueueSiteInstallAndLaunch(full, configSig, depSig);
      } else {
        // Launch asynchronously so one slow Vite server doesn't stall other sites
        void launchViteForSite(full, configSig, depSig);
      }
    }
  } finally {
    syncInProgress = false;
  }
}

function startGateway() {
  if (shuttingDown) return;
  const child = spawnChild('gateway', 'node', [path.join(ROOT_DIR, 'server', 'index.mjs')], {
    PORT: String(GATEWAY_PORT),
    MARKETING_DEV_URL: `http://127.0.0.1:${MARKETING_PORT}`,
    DEV_SITE_PROXIES_FILE: PROXIES_FILE,
    WATCH_INTERVAL_MS: String(WATCH_INTERVAL_MS),
  });
  gatewayChild = child;

  const clearRef = () => {
    if (gatewayChild === child) {
      gatewayChild = null;
    }
  };
  child.once('exit', clearRef);
  child.once('error', clearRef);
}

async function restartGateway() {
  if (shuttingDown) return;

  if (gatewayRestarting) {
    gatewayRestartPending = true;
    return;
  }

  const oldChild = gatewayChild;
  if (!oldChild || oldChild.exitCode !== null || oldChild.signalCode !== null) {
    gatewayChild = null;
    console.log('\n[dev] server/*.mjs changed — starting gateway...');
    startGateway();
    return;
  }

  gatewayRestarting = true;
  gatewayChild = null;
  console.log('\n[dev] server/*.mjs changed — restarting gateway...');

  await killChildWithFallback(oldChild, 2000);
  gatewayRestarting = false;

  if (shuttingDown) return;

  gatewayRestartPending = false;
  startGateway();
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

  if (changed) {
    void restartGateway();
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(watchTimer);

  const stops = [];
  if (gatewayChild) stops.push(killChildWithFallback(gatewayChild, 1500));
  if (marketingChild) stops.push(killChildWithFallback(marketingChild, 1500));
  if (activeInstallChild) stops.push(killChildWithFallback(activeInstallChild, 1500));
  for (const state of siteStates.values()) {
    if (state.child) stops.push(killChildWithFallback(state.child, 1500));
  }

  await Promise.allSettled(stops);

  try {
    fs.rmSync(PROXIES_FILE, { force: true });
    fs.rmSync(`${PROXIES_FILE}.tmp`, { force: true });
  } catch {
    // ignore
  }

  process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

if (HOST_SITES_DIR) {
  console.log(`[dev] Syncing host sites from ${HOST_SITES_DIR} -> ${SITES_DIR} (isolating node_modules)`);
  syncHostSitesDir(HOST_SITES_DIR, SITES_DIR);
}

seedInstalledDepSignatures();
writeProxiesFile();
startMarketingVite();
void syncViteMinisites();
startGateway();

const watchTimer = setInterval(() => {
  if (HOST_SITES_DIR) {
    syncHostSitesDir(HOST_SITES_DIR, SITES_DIR);
  }
  void syncViteMinisites();
  watchServerFiles();
}, WATCH_INTERVAL_MS);
