import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { shouldIgnoreSitesDir, syncHostSitesDir } from '../server/watcher.mjs';
import { discoverSites, resolveMinisite } from '../server/sites.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SITES_DIR = path.join(ROOT_DIR, 'sites');
const SERVER_DIR = path.join(ROOT_DIR, 'server');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 20000, intervalMs = 150, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await delay(intervalMs);
  }
  const extra = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out waiting for ${label}${extra}`);
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'manual' });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

async function fetchJson(url) {
  const res = await fetch(url);
  const json = await res.json();
  return { status: res.status, json };
}

function fetchRawStatus(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: rawPath }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
  });
}

function connectSse(url) {
  const events = [];
  const parsed = new URL(url);
  let req;
  let buffer = '';

  const connected = new Promise((resolve, reject) => {
    req = http.get(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        headers: { accept: 'text/event-stream' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`SSE failed with HTTP ${res.statusCode}`));
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          const parts = buffer.split('\n\n');
          buffer = parts.pop() || '';
          for (const frame of parts) {
            const dataLine = frame
              .split('\n')
              .find((line) => line.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const payload = JSON.parse(dataLine.slice(6));
              events.push(payload);
              if (payload.type === 'connected') {
                resolve();
              }
            } catch {
              // ignore non-JSON frames
            }
          }
        });
      },
    );
    req.on('error', reject);
  });

  return {
    events,
    connected,
    close() {
      req?.destroy();
    },
  };
}

function openRawWebSocket(port, urlPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const key = crypto.randomBytes(16).toString('base64');
      socket.write(
        [
          `GET ${urlPath} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Protocol: vite-hmr',
          '',
          '',
        ].join('\r\n'),
      );
    });

    let headerBuf = '';
    const onData = (chunk) => {
      headerBuf += chunk.toString('latin1');
      if (headerBuf.includes('\r\n\r\n')) {
        socket.off('data', onData);
        if (headerBuf.startsWith('HTTP/1.1 101')) {
          resolve(socket);
        } else {
          socket.destroy();
          reject(new Error(`Expected 101 Switching Protocols, got: ${headerBuf.split('\r\n')[0]}`));
        }
      }
    };

    socket.on('data', onData);
    socket.once('error', reject);
  });
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    timer.unref?.();
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

test('shouldIgnoreSitesDir ignores Vite dist but watches static root: dist', () => {
  const tempRoot = fs.mkdtempSync(path.join(ROOT_DIR, '.tmp-watcher-test-'));
  try {
    const viteSite = path.join(tempRoot, 'c1', 'viteapp');
    fs.mkdirSync(path.join(viteSite, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(viteSite, 'vite.config.js'), 'export default {};\n');

    const staticDistSite = path.join(tempRoot, 'c1', 'staticdist');
    fs.mkdirSync(path.join(staticDistSite, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(staticDistSite, 'site.json'),
      JSON.stringify({ type: 'static', root: 'dist' }),
    );
    fs.writeFileSync(path.join(staticDistSite, 'dist', 'index.html'), '<h1>hi</h1>');

    const buildOnlySite = path.join(tempRoot, 'c1', 'buildonly');
    fs.mkdirSync(path.join(buildOnlySite, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(buildOnlySite, 'package.json'),
      JSON.stringify({ name: 'buildonly', scripts: { build: 'echo build' } }),
    );
    fs.writeFileSync(path.join(buildOnlySite, 'dist', 'index.html'), '<h1>prebuilt</h1>');

    assert.equal(shouldIgnoreSitesDir(tempRoot, viteSite, 'node_modules'), true);
    assert.equal(shouldIgnoreSitesDir(tempRoot, viteSite, 'dist'), true);
    assert.equal(shouldIgnoreSitesDir(tempRoot, staticDistSite, 'dist'), false);
    assert.equal(shouldIgnoreSitesDir(tempRoot, staticDistSite, 'node_modules'), true);
    assert.equal(shouldIgnoreSitesDir(tempRoot, buildOnlySite, 'dist'), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('resolveMinisite and discoverSites tolerate malformed site.json field types without throwing', () => {
  const tempRoot = fs.mkdtempSync(path.join(ROOT_DIR, '.tmp-sites-meta-test-'));
  try {
    const badType = path.join(tempRoot, 'c1', 'badtype');
    fs.mkdirSync(badType, { recursive: true });
    fs.writeFileSync(path.join(badType, 'site.json'), JSON.stringify({ type: 1, title: 42 }));
    fs.writeFileSync(path.join(badType, 'index.html'), '<h1>badtype</h1>');

    const badRoot = path.join(tempRoot, 'c1', 'badroot');
    fs.mkdirSync(badRoot, { recursive: true });
    fs.writeFileSync(
      path.join(badRoot, 'site.json'),
      JSON.stringify({ type: 'static', root: false, tags: 'not-an-array' }),
    );
    fs.writeFileSync(path.join(badRoot, 'index.html'), '<h1>badroot</h1>');

    const escapeRoot = path.join(tempRoot, 'c1', 'escaperoot');
    fs.mkdirSync(escapeRoot, { recursive: true });
    fs.writeFileSync(
      path.join(escapeRoot, 'site.json'),
      JSON.stringify({ type: 'static', root: '../../etc' }),
    );
    fs.writeFileSync(path.join(escapeRoot, 'index.html'), '<h1>escape</h1>');

    const catalog = discoverSites(tempRoot);
    assert.equal(catalog.sites.length, 3);
    assert.equal(resolveMinisite(tempRoot, 'c1', 'badtype').type, 'static');
    assert.equal(resolveMinisite(tempRoot, 'c1', 'badroot').serveRoot, badRoot);
    assert.equal(resolveMinisite(tempRoot, 'c1', 'escaperoot').serveRoot, escapeRoot);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('syncHostSitesDir isolates node_modules, preserves hidden site inputs, and handles file<->dir swaps', () => {
  const tempBase = fs.mkdtempSync(path.join(ROOT_DIR, '.tmp-sync-test-'));
  const hostSites = path.join(tempBase, 'host-sites');
  const containerSites = path.join(tempBase, 'container-sites');

  try {
    const hostVite = path.join(hostSites, 'c2', 'app1');
    fs.mkdirSync(path.join(hostVite, 'node_modules', 'host-only-pkg'), { recursive: true });
    fs.writeFileSync(path.join(hostVite, 'node_modules', 'host-only-pkg', 'index.js'), 'host');
    fs.writeFileSync(path.join(hostVite, 'vite.config.js'), "export default { base: '/c2/app1/' };\n");
    fs.writeFileSync(path.join(hostVite, 'index.html'), '<h1>v1</h1>');
    fs.writeFileSync(path.join(hostVite, '.env.development'), 'VITE_BANNER=hello-docker\n');
    fs.writeFileSync(path.join(hostVite, '.DS_Store'), 'junk');

    const hostStaticDist = path.join(hostSites, 'c2', 'staticdist');
    fs.mkdirSync(path.join(hostStaticDist, 'dist', '.well-known'), { recursive: true });
    fs.writeFileSync(
      path.join(hostStaticDist, 'site.json'),
      JSON.stringify({ type: 'static', root: 'dist' }),
    );
    fs.writeFileSync(path.join(hostStaticDist, 'dist', 'index.html'), '<h1>static-dist</h1>');
    fs.writeFileSync(path.join(hostStaticDist, 'dist', '.well-known', 'security.txt'), 'Contact: test');
    fs.writeFileSync(path.join(hostStaticDist, 'dist', 'morph'), 'i-am-a-file');

    const containerVite = path.join(containerSites, 'c2', 'app1');
    fs.mkdirSync(path.join(containerVite, 'node_modules', 'linux-only-pkg'), { recursive: true });
    fs.writeFileSync(path.join(containerVite, 'node_modules', 'linux-only-pkg', 'index.js'), 'linux');

    syncHostSitesDir(hostSites, containerSites);

    // Host node_modules and .DS_Store are NOT copied; container Linux node_modules IS preserved
    assert.equal(fs.existsSync(path.join(containerVite, 'node_modules', 'host-only-pkg')), false);
    assert.equal(fs.existsSync(path.join(containerVite, '.DS_Store')), false);
    assert.equal(fs.existsSync(path.join(containerVite, 'node_modules', 'linux-only-pkg', 'index.js')), true);

    // Legitimate hidden files (.env.development, .well-known/*) and static dist/ ARE mirrored
    assert.equal(fs.readFileSync(path.join(containerVite, '.env.development'), 'utf8'), 'VITE_BANNER=hello-docker\n');
    assert.equal(
      fs.readFileSync(path.join(containerSites, 'c2', 'staticdist', 'dist', '.well-known', 'security.txt'), 'utf8'),
      'Contact: test',
    );
    assert.equal(
      fs.readFileSync(path.join(containerSites, 'c2', 'staticdist', 'dist', 'morph'), 'utf8'),
      'i-am-a-file',
    );

    // File -> directory replacement on host mirrors cleanly without throwing
    const morphPath = path.join(hostStaticDist, 'dist', 'morph');
    fs.rmSync(morphPath, { force: true });
    fs.mkdirSync(morphPath, { recursive: true });
    fs.writeFileSync(path.join(morphPath, 'logo.svg'), '<svg/>');
    syncHostSitesDir(hostSites, containerSites);
    assert.equal(
      fs.readFileSync(path.join(containerSites, 'c2', 'staticdist', 'dist', 'morph', 'logo.svg'), 'utf8'),
      '<svg/>',
    );

    // Directory -> file replacement on host mirrors cleanly without throwing
    fs.rmSync(morphPath, { recursive: true, force: true });
    fs.writeFileSync(morphPath, 'back-to-file');
    syncHostSitesDir(hostSites, containerSites);
    assert.equal(
      fs.readFileSync(path.join(containerSites, 'c2', 'staticdist', 'dist', 'morph'), 'utf8'),
      'back-to-file',
    );

    // Removing the entire minisite on host removes it (including container node_modules)
    fs.rmSync(hostVite, { recursive: true, force: true });
    syncHostSitesDir(hostSites, containerSites);
    assert.equal(fs.existsSync(containerVite), false);
    assert.equal(fs.existsSync(path.join(containerSites, 'c2', 'staticdist', 'dist', 'index.html')), true);
  } finally {
    fs.rmSync(tempBase, { recursive: true, force: true });
  }
});

test('production mode disables dev endpoints and static live-reload injection', async () => {
  const prodPort = 3469;
  const child = spawn('node', [path.join(SERVER_DIR, 'index.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(prodPort),
      HOST: '127.0.0.1',
      MARKETING_DEV_URL: '',
      DEV_SITE_PROXIES: '',
      DEV_SITE_PROXIES_FILE: '',
    },
    stdio: 'pipe',
  });

  try {
    await waitFor(async () => {
      const { status, json } = await fetchJson(`http://127.0.0.1:${prodPort}/healthz`);
      return status === 200 && json.mode === 'production';
    }, { label: 'production gateway startup' });

    // Independent of whether apps/marketing/dist is built, dev endpoints must never return SSE or dev JSON
    const eventsRes = await fetchText(`http://127.0.0.1:${prodPort}/__notslop_events`);
    assert.equal(eventsRes.headers.get('content-type')?.includes('text/event-stream'), false);

    const statusRes = await fetchText(`http://127.0.0.1:${prodPort}/__notslop_dev_status`);
    assert.equal(statusRes.headers.get('content-type')?.includes('application/json'), false);

    const staticRes = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design1/`);
    assert.equal(staticRes.status, 200);
    assert.equal(staticRes.text.includes('/__notslop_events'), false);

    // Mentor My Steps showcase: design1 (Clean Editorial) & design2 (Crest Editorial)
    const m1Redirect = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design1`);
    assert.equal(m1Redirect.status, 302);
    assert.equal(m1Redirect.headers.get('location'), '/mentormysteps/design1/');

    const m1Index = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design1/`);
    assert.equal(m1Index.status, 200);
    assert.match(m1Index.text, /Mentor My Steps/i);
    const m1Programs = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design1/programs.html`);
    assert.equal(m1Programs.status, 200);
    const m1Logo = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design1/assets/logo.svg`);
    assert.equal(m1Logo.status, 200);

    const m2Index = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design2/`);
    assert.equal(m2Index.status, 200);
    assert.match(m2Index.text, /Mentor My Steps/i);
    const m2Donate = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design2/donate.html`);
    assert.equal(m2Donate.status, 200);
    const m2Logo = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design2/assets/images/logo-color.svg`);
    assert.equal(m2Logo.status, 200);

    // Downloadable ZIP archives for each design concept
    for (const design of ['design1', 'design2']) {
      const zipUrl = `http://127.0.0.1:${prodPort}/mentormysteps/${design}.zip`;
      const zipRes = await fetch(zipUrl);
      assert.equal(zipRes.status, 200, `${design}.zip should return 200`);
      assert.equal(zipRes.headers.get('content-type'), 'application/zip');
      assert.equal(
        zipRes.headers.get('content-disposition'),
        `attachment; filename="mentormysteps-${design}.zip"`,
      );
      const zipBytes = Buffer.from(await zipRes.arrayBuffer());
      assert.equal(zipBytes.subarray(0, 4).toString('binary'), 'PK\x03\x04');

      const headRes = await fetch(zipUrl, { method: 'HEAD' });
      assert.equal(headRes.status, 200);
      assert.equal(Number(headRes.headers.get('content-length')), zipBytes.length);

      const postRes = await fetch(zipUrl, { method: 'POST' });
      assert.equal(postRes.status, 405);
    }

    const trailingSlashZip = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/design1.zip/`);
    assert.equal(trailingSlashZip.status, 404);
    const missingZip = await fetchText(`http://127.0.0.1:${prodPort}/mentormysteps/missing.zip`);
    assert.equal(missingZip.status, 404);

    // Verify /api/sites reports notslop.design, excludes removed client1, and exposes Mentor My Steps
    const apiSites = await fetchJson(`http://127.0.0.1:${prodPort}/api/sites`);
    assert.equal(apiSites.status, 200);
    assert.equal(apiSites.json.domain, 'notslop.design');
    assert.equal(
      apiSites.json.clients.some((c) => c.slug === 'client1'),
      false,
    );
    const mmsClient = apiSites.json.clients.find((c) => c.slug === 'mentormysteps');
    assert.ok(mmsClient, 'mentormysteps client should appear in /api/sites');
    assert.equal(mmsClient.name, 'Mentor My Steps');
    assert.equal(mmsClient.urlPath, '/mentormysteps');
    assert.deepEqual(
      mmsClient.designs.map((d) => d.design),
      ['design1', 'design2'],
    );
    assert.deepEqual(
      mmsClient.designs.map((d) => d.title),
      [
        'Mentor My Steps — Concept 1 (Clean Editorial)',
        'Mentor My Steps — Concept 2 (Crest Editorial)',
      ],
    );
    assert.deepEqual(
      mmsClient.designs.map((d) => d.downloadUrl),
      ['/mentormysteps/design1.zip', '/mentormysteps/design2.zip'],
    );

    // Internal metadata, server files, dotfiles, and review notes must never be served publicly,
    // including encoded path-traversal and case variants.
    for (const blocked of [
      '/mentormysteps/design1/server.mjs',
      '/mentormysteps/design1/site.json',
      '/mentormysteps/design1/SITE.JSON',
      '/mentormysteps/design1/README.md',
      '/mentormysteps/design1/.gitignore',
      '/mentormysteps/design1/review/owner-brief.md',
      '/mentormysteps/design1/Review/owner-brief.md',
      '/mentormysteps/design1/assets%2F..%2Freview%2Fowner-brief.md',
      '/mentormysteps/design1/assets/..%2Freview/owner-brief.md',
      '/mentormysteps/design1/%2e/server.mjs',
      '/mentormysteps/design1/assets%2F..%2Fserver.mjs',
      '/mentormysteps/design1/x/..%2Fsite.json',
      '/mentormysteps/design2/server.mjs',
      '/mentormysteps/design2/site.json',
      '/mentormysteps/design2/SITE.JSON',
      '/mentormysteps/design2/README.md',
      '/mentormysteps/design2/%2e/server.mjs',
      '/mentormysteps/design2/assets%2F..%2Fserver.mjs',
    ]) {
      const blockedRes = await fetchText(`http://127.0.0.1:${prodPort}${blocked}`);
      assert.equal(blockedRes.status, 404, `${blocked} should be 404`);
    }

    // Raw-wire HTTP requests (no client URL normalization, equivalent to curl --path-as-is)
    for (const rawBlocked of [
      '/mentormysteps/design1/assets/../server.mjs',
      '/mentormysteps/design1/%2e/server.mjs',
      '/mentormysteps/design1/assets%2F..%2Fserver.mjs',
      '/mentormysteps/design1/assets/../review/owner-brief.md',
      '/mentormysteps/design1/assets%2F..%2Freview%2Fowner-brief.md',
      '/mentormysteps/design2/assets/../server.mjs',
      '/mentormysteps/design2/assets%2F..%2Fserver.mjs',
    ]) {
      assert.equal(await fetchRawStatus(prodPort, rawBlocked), 404, `raw ${rawBlocked} should be 404`);
    }

    assert.equal(fs.existsSync(path.join(SITES_DIR, 'mentormysteps', 'design1', 'archive')), false);
    assert.equal(fs.existsSync(path.join(SITES_DIR, 'mentormysteps', 'design2', 'archive')), false);
  } finally {
    await stopProcess(child);
  }
});

test('standalone mentormysteps server.mjs serves static pages and blocks internal files including traversal variants', async () => {
  for (const [design, port] of [
    ['design1', 3471],
    ['design2', 3472],
  ]) {
    const serverPath = path.join(SITES_DIR, 'mentormysteps', design, 'server.mjs');
    const child = spawn('node', [serverPath], {
      cwd: path.dirname(serverPath),
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: 'pipe',
    });

    try {
      await waitFor(
        async () => {
          const res = await fetchText(`http://127.0.0.1:${port}/`);
          return res.status === 200 && /Mentor My Steps/i.test(res.text);
        },
        { label: `standalone ${design} server startup` },
      );

      for (const blocked of [
        '/server.mjs',
        '/site.json',
        '/SITE.JSON',
        '/README.md',
        '/%2e/server.mjs',
        '/assets/../server.mjs',
        '/assets%2F..%2Fserver.mjs',
        '/x/..%2Fsite.json',
        '/.gitignore',
        '/.ENV',
        '/.GIT/config',
        '/review/owner-brief.md',
        '/assets%2F..%2Freview%2Fowner-brief.md',
      ]) {
        assert.equal(await fetchRawStatus(port, blocked), 404, `standalone ${design} ${blocked} should be 404`);
      }
    } finally {
      await stopProcess(child);
    }
  }
});

test('full dev mode: marketing/minisite port collision, abbreviated deps, default-base Vite, static bootId reload, and WS restart', async () => {
  const gatewayPort = 3461;
  const marketingPort = 5373;
  const occupiedMinisitePort = marketingPort + 3; // also occupy a minisite port

  // Unique fixtures owned solely by this test run so existing developer sites/ files are never touched
  const tempClientDir = fs.mkdtempSync(path.join(SITES_DIR, 'devtest_'));
  const clientSlug = path.basename(tempClientDir);
  const preexistingViteKey = `${clientSlug}/baselinevite`;
  const preexistingViteDir = path.join(tempClientDir, 'baselinevite');
  fs.mkdirSync(preexistingViteDir, { recursive: true });
  fs.writeFileSync(
    path.join(preexistingViteDir, 'site.json'),
    JSON.stringify({ type: 'vite', title: 'Baseline Vite' }),
  );
  fs.writeFileSync(
    path.join(preexistingViteDir, 'vite.config.js'),
    `export default { base: '/${preexistingViteKey}/' };\n`,
  );
  fs.writeFileSync(
    path.join(preexistingViteDir, 'index.html'),
    '<!doctype html><html><body><h1>Baseline Vite OK</h1></body></html>',
  );
  const tempServerFile = path.join(
    SERVER_DIR,
    `__dev_restart_${process.pid}_${crypto.randomBytes(4).toString('hex')}.mjs`,
  );

  const lockfilePath = path.join(ROOT_DIR, 'pnpm-lock.yaml');
  const lockfileBefore = fs.readFileSync(lockfilePath, 'utf8');

  // Occupy BOTH the requested marketing port AND a minisite port with unrelated servers
  const unrelatedMarketingServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('UNRELATED_MARKETING_SERVICE');
  });
  await new Promise((resolve) =>
    unrelatedMarketingServer.listen(marketingPort, '127.0.0.1', resolve),
  );

  const unrelatedServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('UNRELATED_SERVICE');
  });
  await new Promise((resolve) =>
    unrelatedServer.listen(occupiedMinisitePort, '127.0.0.1', resolve),
  );

  const devChild = spawn('node', [path.join(ROOT_DIR, 'scripts', 'dev.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(gatewayPort),
      MARKETING_PORT: String(marketingPort),
      WATCH_INTERVAL_MS: '250',
      VITE_READY_TIMEOUT_MS: '2500',
    },
    stdio: 'pipe',
  });

  let sse = null;
  let wsSocket = null;

  try {
    // 1. Wait for gateway, marketing Vite, and pre-existing baseline Vite minisite to be ready
    await waitFor(async () => {
      const { status, json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return status === 200 && json.devSites?.[preexistingViteKey]?.status === 'ready';
    }, { timeoutMs: 20000, label: `dev gateway + ${preexistingViteKey} ready` });

    const baselineHome = await fetchText(`http://127.0.0.1:${gatewayPort}/`);
    assert.equal(baselineHome.status, 200);
    assert.match(baselineHome.text, /\/@vite\/client/);
    assert.equal(baselineHome.text.includes('UNRELATED_MARKETING_SERVICE'), false);

    const initialDevStatus = (await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`)).json;
    assert.equal(initialDevStatus.marketingDev?.status, 'ready');
    assert.notEqual(initialDevStatus.marketingDevUrl, `http://127.0.0.1:${marketingPort}`);

    const baselineViteRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${preexistingViteKey}/`);
    assert.equal(baselineViteRes.status, 200);
    assert.equal(baselineViteRes.text.includes(`/${preexistingViteKey}/@vite/client`), true);

    const baselineStatic = await fetchText(`http://127.0.0.1:${gatewayPort}/mentormysteps/design1/`);
    assert.equal(baselineStatic.status, 200);
    assert.match(baselineStatic.text, /\/__notslop_events/);
    assert.equal(baselineStatic.text.includes(initialDevStatus.bootId), true);

    // Connect SSE stream
    sse = connectSse(`http://127.0.0.1:${gatewayPort}/__notslop_events`);
    await sse.connected;

    // 2. Static minisite with root: "dist", spaFallback: true, .well-known allowed, .env blocked
    const staticKey = `${clientSlug}/staticdist`;
    const staticDistDir = path.join(tempClientDir, 'staticdist');
    fs.mkdirSync(path.join(staticDistDir, 'dist', '.well-known'), { recursive: true });
    fs.writeFileSync(
      path.join(staticDistDir, 'site.json'),
      JSON.stringify({ type: 'static', root: 'dist', spaFallback: true, title: 'Static Dist' }),
    );
    fs.writeFileSync(
      path.join(staticDistDir, 'dist', 'index.html'),
      '<!doctype html><html><body><h1>Static Dist v1</h1></body></html>',
    );
    fs.writeFileSync(path.join(staticDistDir, 'dist', '.env'), 'SECRET=nope\n');
    fs.writeFileSync(path.join(staticDistDir, 'dist', '.well-known', 'security.txt'), 'Contact: ok');

    await waitFor(
      () => sse.events.some((e) => e.type === 'sites-changed' && e.sites?.includes(staticKey)),
      { label: `SSE sites-changed for ${staticKey}` },
    );

    const staticRootRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${staticKey}/`);
    assert.equal(staticRootRes.status, 200);
    assert.match(staticRootRes.text, /Static Dist v1/);
    assert.match(staticRootRes.text, /\/__notslop_events/);

    const staticSpaRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${staticKey}/nested/page`);
    assert.equal(staticSpaRes.status, 200);
    assert.match(staticSpaRes.text, /Static Dist v1/);
    assert.match(staticSpaRes.text, /\/__notslop_events/);

    const envRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${staticKey}/.env`);
    assert.equal(envRes.status, 404);
    const upperEnvRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${staticKey}/.ENV`);
    assert.equal(upperEnvRes.status, 404);

    // Internal files are also blocked in dev mode, including encoded traversal bypasses
    for (const blocked of [
      '/mentormysteps/design1/server.mjs',
      '/mentormysteps/design1/assets%2F..%2Fserver.mjs',
      '/mentormysteps/design1/review/owner-brief.md',
      '/mentormysteps/design1/assets%2F..%2Freview%2Fowner-brief.md',
      '/mentormysteps/design2/server.mjs',
      '/mentormysteps/design2/assets%2F..%2Fserver.mjs',
    ]) {
      const devBlockedRes = await fetchText(`http://127.0.0.1:${gatewayPort}${blocked}`);
      assert.equal(devBlockedRes.status, 404, `dev ${blocked} should be 404`);
    }

    const devZipRes = await fetch(`http://127.0.0.1:${gatewayPort}/${staticKey}.zip`);
    assert.equal(devZipRes.status, 200);
    assert.equal(devZipRes.headers.get('content-type'), 'application/zip');
    assert.equal(
      devZipRes.headers.get('content-disposition'),
      `attachment; filename="${clientSlug}-staticdist.zip"`,
    );
    const devZipBuf = Buffer.from(await devZipRes.arrayBuffer());
    assert.equal(devZipBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');

    const wellKnownRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${staticKey}/.well-known/security.txt`);
    assert.equal(wellKnownRes.status, 200);
    assert.equal(wellKnownRes.text, 'Contact: ok');

    const beforeEditLen = sse.events.length;
    fs.writeFileSync(
      path.join(staticDistDir, 'dist', 'index.html'),
      '<!doctype html><html><body><h1>Static Dist v2</h1></body></html>',
    );
    await waitFor(
      () =>
        sse.events
          .slice(beforeEditLen)
          .some((e) => e.type === 'static-changed' && e.siteKey === staticKey),
      { label: 'SSE static-changed for static root: dist edit' },
    );
    assert.equal(
      sse.events.slice(beforeEditLen).some((e) => e.type === 'static-changed' && e.siteKey === 'mentormysteps/design1'),
      false,
    );

    // 3. New Vite minisite with abbreviated semver ("^6"), stale installed version, and default-base vite.config.js
    const viteKey = `${clientSlug}/vitedemo`;
    const viteDemoDir = path.join(tempClientDir, 'vitedemo');
    fs.mkdirSync(path.join(viteDemoDir, 'node_modules', 'vite'), { recursive: true });
    // Plant an incompatible stale version (0.0.1 vs ^6) without .notslop-dep-sig so pnpm reconciles it
    fs.writeFileSync(
      path.join(viteDemoDir, 'node_modules', 'vite', 'package.json'),
      JSON.stringify({ name: 'vite', version: '0.0.1' }),
    );
    fs.writeFileSync(path.join(viteDemoDir, 'site.json'), JSON.stringify({ type: 'vite', title: 'Dynamic Vite Demo' }));
    fs.writeFileSync(
      path.join(viteDemoDir, 'package.json'),
      JSON.stringify({
        name: `@notslop/${clientSlug}-vitedemo`,
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: { vite: '^6' },
      }),
    );
    // Deliberately omit `base` in vite.config.js to verify supervisor injects `--base /<client>/<design>/`
    fs.writeFileSync(path.join(viteDemoDir, 'vite.config.js'), 'export default {};\n');
    fs.writeFileSync(
      path.join(viteDemoDir, 'main.js'),
      "document.body.dataset.loaded = 'ok';\n",
    );
    fs.writeFileSync(
      path.join(viteDemoDir, 'index.html'),
      '<!doctype html><html><body><h1>Dynamic Vite OK</h1><script type="module" src="./main.js"></script></body></html>',
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return json.devSites?.[viteKey]?.status === 'ready';
    }, { timeoutMs: 30000, label: `${viteKey} ready` });

    const installedVitePkg = JSON.parse(
      fs.readFileSync(path.join(viteDemoDir, 'node_modules', 'vite', 'package.json'), 'utf8'),
    );
    assert.equal(installedVitePkg.version.startsWith('6.'), true);
    assert.equal(fs.existsSync(path.join(viteDemoDir, 'node_modules', '.notslop-dep-sig')), true);

    const viteStatus = (await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`)).json;
    assert.notEqual(viteStatus.devSites[viteKey].port, occupiedMinisitePort);

    const viteRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${viteKey}/`);
    assert.equal(viteRes.status, 200);
    assert.match(viteRes.text, /Dynamic Vite OK/);
    assert.equal(viteRes.text.includes(`/${viteKey}/@vite/client`), true);
    assert.equal(viteRes.text.includes('UNRELATED_SERVICE'), false);

    // Verify minisite JS asset routes cleanly through the minisite prefix
    const viteJsRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${viteKey}/main.js`);
    assert.equal(viteJsRes.status, 200);
    assert.match(viteJsRes.text, /loaded/);
    assert.equal(fs.readFileSync(lockfilePath, 'utf8'), lockfileBefore);

    // 3b. Remove the last declared dependency from vitedemo -> pnpm prunes stale node_modules/vite
    fs.writeFileSync(
      path.join(viteDemoDir, 'package.json'),
      JSON.stringify({
        name: `@notslop/${clientSlug}-vitedemo`,
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: {},
      }),
    );
    await waitFor(
      async () => {
        const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
        return (
          json.devSites?.[viteKey]?.status === 'ready' &&
          !fs.existsSync(path.join(viteDemoDir, 'node_modules', 'vite'))
        );
      },
      { timeoutMs: 30000, label: 'pruned final dependency and kept vitedemo ready' },
    );

    // 3c. Static -> Vite transition emits static-changed so already-open static tabs reload
    const modeFlipKey = `${clientSlug}/modeflip`;
    const modeFlipDir = path.join(tempClientDir, 'modeflip');
    fs.mkdirSync(modeFlipDir, { recursive: true });
    fs.writeFileSync(
      path.join(modeFlipDir, 'index.html'),
      '<!doctype html><html><body><h1>Mode Flip Static</h1></body></html>',
    );
    await waitFor(
      () => sse.events.some((e) => e.type === 'sites-changed' && e.sites?.includes(modeFlipKey)),
      { label: `${modeFlipKey} discovered as static` },
    );
    const beforeFlipLen = sse.events.length;
    fs.writeFileSync(path.join(modeFlipDir, 'vite.config.js'), 'export default {};\n');
    await waitFor(
      () =>
        sse.events
          .slice(beforeFlipLen)
          .some((e) => e.type === 'static-changed' && e.siteKey === modeFlipKey),
      { label: `SSE static-changed emitted on static -> Vite switch for ${modeFlipKey}` },
    );
    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return json.devSites?.[modeFlipKey]?.status === 'ready';
    }, { timeoutMs: 15000, label: `${modeFlipKey} ready as Vite` });

    // 4. Vite returning HTTP 404 (missing index.html) stays unready -> error -> recovers when index.html added
    const noIndexKey = `${clientSlug}/noindex`;
    const noIndexDir = path.join(tempClientDir, 'noindex');
    fs.mkdirSync(noIndexDir, { recursive: true });
    fs.writeFileSync(path.join(noIndexDir, 'site.json'), JSON.stringify({ type: 'vite' }));
    fs.writeFileSync(
      path.join(noIndexDir, 'vite.config.js'),
      `export default { base: '/${noIndexKey}/' };\n`,
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return json.devSites?.[noIndexKey]?.status === 'error';
    }, { timeoutMs: 12000, label: `${noIndexKey} fails readiness on 404` });

    const statusPageRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${noIndexKey}/`);
    assert.equal(statusPageRes.status, 503);
    assert.match(statusPageRes.text, /DEV \/ error/);
    // Verify 503 status page reconciles against /__notslop_dev_status on load/reconnect
    assert.match(statusPageRes.text, /\/__notslop_dev_status/);

    fs.writeFileSync(
      path.join(noIndexDir, 'index.html'),
      '<!doctype html><html><body><h1>Added Index OK</h1></body></html>',
    );
    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return json.devSites?.[noIndexKey]?.status === 'ready';
    }, { timeoutMs: 12000, label: `${noIndexKey} recovers after adding index.html` });

    const addedIndexRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${noIndexKey}/`);
    assert.equal(addedIndexRes.status, 200);
    assert.match(addedIndexRes.text, /Added Index OK/);

    // 4b. Convert Vite site back to static -> removed from devSites, served as static
    fs.rmSync(path.join(noIndexDir, 'vite.config.js'), { force: true });
    fs.rmSync(path.join(noIndexDir, 'site.json'), { force: true });
    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return !json.devSites?.[noIndexKey];
    }, { timeoutMs: 10000, label: `${noIndexKey} removed from devSites after switching to static` });
    const nowStaticRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${noIndexKey}/`);
    assert.equal(nowStaticRes.status, 200);
    assert.match(nowStaticRes.text, /\/__notslop_events/);

    // 5. Dependency install failure with partial node_modules -> fix package.json -> recovery
    const depFailKey = `${clientSlug}/depfail`;
    const depFailDir = path.join(tempClientDir, 'depfail');
    fs.mkdirSync(path.join(depFailDir, 'node_modules', 'partial-dir'), { recursive: true });
    fs.writeFileSync(path.join(depFailDir, 'site.json'), JSON.stringify({ type: 'vite' }));
    fs.writeFileSync(
      path.join(depFailDir, 'package.json'),
      JSON.stringify({
        name: `@notslop/${clientSlug}-depfail`,
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: { 'nonexistent-notslop-pkg-404-xyz': '99.99.99' },
      }),
    );
    fs.writeFileSync(
      path.join(depFailDir, 'vite.config.js'),
      `export default { base: '/${depFailKey}/' };\n`,
    );
    fs.writeFileSync(
      path.join(depFailDir, 'index.html'),
      '<!doctype html><html><body><h1>Dep Recovery OK</h1></body></html>',
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return json.devSites?.[depFailKey]?.status === 'error';
    }, { timeoutMs: 25000, label: `${depFailKey} error status` });

    fs.writeFileSync(
      path.join(depFailDir, 'package.json'),
      JSON.stringify({
        name: `@notslop/${clientSlug}-depfail`,
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: { vite: '^6.2.0' },
      }),
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return json.devSites?.[depFailKey]?.status === 'ready';
    }, { timeoutMs: 30000, label: `${depFailKey} recovery to ready` });

    const depRecoveredRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${depFailKey}/`);
    assert.equal(depRecoveredRes.status, 200);
    assert.match(depRecoveredRes.text, /Dep Recovery OK/);

    // 6. Gateway restart while an upgraded WebSocket HMR connection and SSE client are open
    const bootBefore = (await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`)).json.bootId;
    wsSocket = await openRawWebSocket(gatewayPort, '/');
    fs.writeFileSync(tempServerFile, '// trigger gateway restart\n');

    await waitFor(async () => {
      const { status, json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return status === 200 && json.bootId && json.bootId !== bootBefore;
    }, { timeoutMs: 10000, label: 'gateway restart with active WebSocket' });

    // 7. Removing unique temp client dir stops dynamic Vite servers and restores 404
    fs.rmSync(tempClientDir, { recursive: true, force: true });
    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__notslop_dev_status`);
      return (
        !json.devSites?.[preexistingViteKey] &&
        !json.devSites?.[viteKey] &&
        !json.devSites?.[noIndexKey] &&
        !json.devSites?.[depFailKey]
      );
    }, { timeoutMs: 10000, label: 'removed minisites pruned from dev status' });

    const goneRes = await fetchText(`http://127.0.0.1:${gatewayPort}/${viteKey}/`);
    assert.equal(goneRes.status, 404);
  } finally {
    sse?.close();
    wsSocket?.destroy();
    await stopProcess(devChild);
    await new Promise((resolve) => unrelatedServer.close(resolve));
    await new Promise((resolve) => unrelatedMarketingServer.close(resolve));
    fs.rmSync(tempClientDir, { recursive: true, force: true });
    fs.rmSync(tempServerFile, { force: true });
  }
});
