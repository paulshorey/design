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

    assert.equal(shouldIgnoreSitesDir(tempRoot, viteSite, 'node_modules'), true);
    assert.equal(shouldIgnoreSitesDir(tempRoot, viteSite, 'dist'), true);
    assert.equal(shouldIgnoreSitesDir(tempRoot, staticDistSite, 'dist'), false);
    assert.equal(shouldIgnoreSitesDir(tempRoot, staticDistSite, 'node_modules'), true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('syncHostSitesDir isolates host/container node_modules while mirroring static dist and pruning removals', () => {
  const tempBase = fs.mkdtempSync(path.join(ROOT_DIR, '.tmp-sync-test-'));
  const hostSites = path.join(tempBase, 'host-sites');
  const containerSites = path.join(tempBase, 'container-sites');

  try {
    // Host has a Vite site with macOS node_modules and a static site served from dist/
    const hostVite = path.join(hostSites, 'c2', 'app1');
    fs.mkdirSync(path.join(hostVite, 'node_modules', 'host-only-pkg'), { recursive: true });
    fs.writeFileSync(path.join(hostVite, 'node_modules', 'host-only-pkg', 'index.js'), 'host');
    fs.writeFileSync(path.join(hostVite, 'vite.config.js'), "export default { base: '/c2/app1/' };\n");
    fs.writeFileSync(path.join(hostVite, 'index.html'), '<h1>v1</h1>');

    const hostStaticDist = path.join(hostSites, 'c2', 'staticdist');
    fs.mkdirSync(path.join(hostStaticDist, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(hostStaticDist, 'site.json'),
      JSON.stringify({ type: 'static', root: 'dist' }),
    );
    fs.writeFileSync(path.join(hostStaticDist, 'dist', 'index.html'), '<h1>static-dist</h1>');

    // Container already has Linux node_modules for c2/app1
    const containerVite = path.join(containerSites, 'c2', 'app1');
    fs.mkdirSync(path.join(containerVite, 'node_modules', 'linux-only-pkg'), { recursive: true });
    fs.writeFileSync(path.join(containerVite, 'node_modules', 'linux-only-pkg', 'index.js'), 'linux');

    syncHostSitesDir(hostSites, containerSites);

    // Host node_modules is NOT copied; container Linux node_modules IS preserved; static dist IS copied
    assert.equal(fs.existsSync(path.join(containerVite, 'node_modules', 'host-only-pkg')), false);
    assert.equal(fs.existsSync(path.join(containerVite, 'node_modules', 'linux-only-pkg', 'index.js')), true);
    assert.equal(fs.readFileSync(path.join(containerVite, 'index.html'), 'utf8'), '<h1>v1</h1>');
    assert.equal(
      fs.readFileSync(path.join(containerSites, 'c2', 'staticdist', 'dist', 'index.html'), 'utf8'),
      '<h1>static-dist</h1>',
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

test('production mode disables dev endpoints, live-reload injection, and custom watchers', async () => {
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

    const eventsRes = await fetchText(`http://127.0.0.1:${prodPort}/__noslop_events`);
    assert.equal(eventsRes.headers.get('content-type')?.includes('text/event-stream'), false);
    assert.equal(eventsRes.headers.get('x-noslop-route'), 'marketing:spa');

    const statusRes = await fetchText(`http://127.0.0.1:${prodPort}/__noslop_dev_status`);
    assert.equal(statusRes.headers.get('content-type')?.includes('application/json'), false);
    assert.equal(statusRes.headers.get('x-noslop-route'), 'marketing:spa');

    const staticRes = await fetchText(`http://127.0.0.1:${prodPort}/client1/design2/`);
    assert.equal(staticRes.status, 200);
    assert.equal(staticRes.text.includes('/__noslop_events'), false);
  } finally {
    await stopProcess(child);
  }
});

test('full dev mode: static SPA/dist reload, Vite discovery/port-collision/retry, and WS gateway restart', async () => {
  const gatewayPort = 3461;
  const marketingPort = 5373;
  const occupiedPort = marketingPort + 2; // 5375 (5374 goes to existing client1/design1)
  const tempClientDir = path.join(SITES_DIR, 'tempclient');
  const tempServerFile = path.join(SERVER_DIR, '__dev_restart_test.mjs');
  const lockfilePath = path.join(ROOT_DIR, 'pnpm-lock.yaml');
  const lockfileBefore = fs.readFileSync(lockfilePath, 'utf8');

  // Occupy port 5375 with an unrelated HTTP server to prove port-collision isolation
  const unrelatedServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('UNRELATED_SERVICE');
  });
  await new Promise((resolve) => unrelatedServer.listen(occupiedPort, '127.0.0.1', resolve));

  const devChild = spawn('node', [path.join(ROOT_DIR, 'scripts', 'dev.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(gatewayPort),
      MARKETING_PORT: String(marketingPort),
      WATCH_INTERVAL_MS: '250',
    },
    stdio: 'pipe',
  });

  let sse = null;
  let wsSocket = null;

  try {
    // 1. Wait for gateway, marketing Vite, and existing client1/design1 to be ready
    await waitFor(async () => {
      const { status, json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return status === 200 && json.devSites?.['client1/design1']?.status === 'ready';
    }, { timeoutMs: 20000, label: 'dev gateway + client1/design1 ready' });

    const baselineHome = await fetchText(`http://127.0.0.1:${gatewayPort}/`);
    assert.equal(baselineHome.status, 200);
    assert.match(baselineHome.text, /@vite\/client/);

    const baselineDesign1 = await fetchText(`http://127.0.0.1:${gatewayPort}/client1/design1/`);
    assert.equal(baselineDesign1.status, 200);
    assert.match(baselineDesign1.text, /client1\/design1\/@vite\/client/);

    const baselineDesign2 = await fetchText(`http://127.0.0.1:${gatewayPort}/client1/design2/`);
    assert.equal(baselineDesign2.status, 200);
    assert.match(baselineDesign2.text, /\/__noslop_events/);

    // Connect SSE stream
    sse = connectSse(`http://127.0.0.1:${gatewayPort}/__noslop_events`);
    await sse.connected;

    // 2. Static minisite with root: "dist" and spaFallback: true
    const staticDistDir = path.join(tempClientDir, 'staticdist');
    fs.mkdirSync(path.join(staticDistDir, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(staticDistDir, 'site.json'),
      JSON.stringify({ type: 'static', root: 'dist', spaFallback: true, title: 'Static Dist' }),
    );
    fs.writeFileSync(
      path.join(staticDistDir, 'dist', 'index.html'),
      '<!doctype html><html><body><h1>Static Dist v1</h1></body></html>',
    );

    await waitFor(
      () => sse.events.some((e) => e.type === 'sites-changed' && e.sites?.includes('tempclient/staticdist')),
      { label: 'SSE sites-changed for tempclient/staticdist' },
    );

    const staticRootRes = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/staticdist/`);
    assert.equal(staticRootRes.status, 200);
    assert.match(staticRootRes.text, /Static Dist v1/);
    assert.match(staticRootRes.text, /\/__noslop_events/);

    const staticSpaRes = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/staticdist/nested/page`);
    assert.equal(staticSpaRes.status, 200);
    assert.match(staticSpaRes.text, /Static Dist v1/);
    assert.match(staticSpaRes.text, /\/__noslop_events/);

    const beforeEditLen = sse.events.length;
    fs.writeFileSync(
      path.join(staticDistDir, 'dist', 'index.html'),
      '<!doctype html><html><body><h1>Static Dist v2</h1></body></html>',
    );
    await waitFor(
      () =>
        sse.events
          .slice(beforeEditLen)
          .some((e) => e.type === 'static-changed' && e.siteKey === 'tempclient/staticdist'),
      { label: 'SSE static-changed for static root: dist edit' },
    );
    assert.equal(
      sse.events.slice(beforeEditLen).some((e) => e.type === 'static-changed' && e.siteKey === 'client1/design2'),
      false,
    );

    // 3. New Vite minisite with declared dependency + port collision avoidance + lockfile untouched
    const viteDemoDir = path.join(tempClientDir, 'vitedemo');
    fs.mkdirSync(viteDemoDir, { recursive: true });
    fs.writeFileSync(
      path.join(viteDemoDir, 'site.json'),
      JSON.stringify({ type: 'vite', title: 'Dynamic Vite Demo' }),
    );
    fs.writeFileSync(
      path.join(viteDemoDir, 'package.json'),
      JSON.stringify({
        name: '@noslop/tempclient-vitedemo',
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: { vite: '^6.2.0' },
      }),
    );
    // Deliberately omit strictPort in vite.config.js to verify supervisor enforces --strictPort and skips occupiedPort
    fs.writeFileSync(
      path.join(viteDemoDir, 'vite.config.js'),
      "export default { base: '/tempclient/vitedemo/' };\n",
    );
    fs.writeFileSync(
      path.join(viteDemoDir, 'index.html'),
      '<!doctype html><html><body><h1>Dynamic Vite OK</h1></body></html>',
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return json.devSites?.['tempclient/vitedemo']?.status === 'ready';
    }, { timeoutMs: 30000, label: 'tempclient/vitedemo ready' });

    const viteStatus = (await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`)).json;
    assert.notEqual(viteStatus.devSites['tempclient/vitedemo'].port, occupiedPort);

    const viteRes = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/vitedemo/`);
    assert.equal(viteRes.status, 200);
    assert.match(viteRes.text, /Dynamic Vite OK/);
    assert.equal(viteRes.text.includes('UNRELATED_SERVICE'), false);
    assert.equal(fs.readFileSync(lockfilePath, 'utf8'), lockfileBefore);

    // 4. Invalid Vite config -> 503 dev error status -> automatic recovery after fix
    const brokenDir = path.join(tempClientDir, 'brokenvite');
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'site.json'), JSON.stringify({ type: 'vite' }));
    fs.writeFileSync(path.join(brokenDir, 'vite.config.js'), 'export default {{{ BROKEN_SYNTAX;\n');
    fs.writeFileSync(
      path.join(brokenDir, 'index.html'),
      '<!doctype html><html><body><h1>Recovered Vite OK</h1></body></html>',
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return json.devSites?.['tempclient/brokenvite']?.status === 'error';
    }, { timeoutMs: 15000, label: 'brokenvite error status' });

    const errPage = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/brokenvite/`);
    assert.equal(errPage.status, 503);
    assert.match(errPage.text, /DEV \/ error/);

    fs.writeFileSync(
      path.join(brokenDir, 'vite.config.js'),
      "export default { base: '/tempclient/brokenvite/' };\n",
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return json.devSites?.['tempclient/brokenvite']?.status === 'ready';
    }, { timeoutMs: 15000, label: 'brokenvite recovery to ready' });

    const recoveredRes = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/brokenvite/`);
    assert.equal(recoveredRes.status, 200);
    assert.match(recoveredRes.text, /Recovered Vite OK/);

    // 5. Dependency install failure with partial node_modules -> fix package.json -> recovery
    const depFailDir = path.join(tempClientDir, 'depfail');
    fs.mkdirSync(path.join(depFailDir, 'node_modules', 'partial-dir'), { recursive: true });
    fs.writeFileSync(path.join(depFailDir, 'site.json'), JSON.stringify({ type: 'vite' }));
    fs.writeFileSync(
      path.join(depFailDir, 'package.json'),
      JSON.stringify({
        name: '@noslop/tempclient-depfail',
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: { 'nonexistent-noslop-pkg-404-xyz': '99.99.99' },
      }),
    );
    fs.writeFileSync(
      path.join(depFailDir, 'vite.config.js'),
      "export default { base: '/tempclient/depfail/' };\n",
    );
    fs.writeFileSync(
      path.join(depFailDir, 'index.html'),
      '<!doctype html><html><body><h1>Dep Recovery OK</h1></body></html>',
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return json.devSites?.['tempclient/depfail']?.status === 'error';
    }, { timeoutMs: 25000, label: 'depfail error status' });

    fs.writeFileSync(
      path.join(depFailDir, 'package.json'),
      JSON.stringify({
        name: '@noslop/tempclient-depfail',
        private: true,
        type: 'module',
        scripts: { dev: 'vite' },
        devDependencies: { vite: '^6.2.0' },
      }),
    );

    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return json.devSites?.['tempclient/depfail']?.status === 'ready';
    }, { timeoutMs: 30000, label: 'depfail recovery to ready' });

    const depRecoveredRes = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/depfail/`);
    assert.equal(depRecoveredRes.status, 200);
    assert.match(depRecoveredRes.text, /Dep Recovery OK/);

    // 6. Gateway restart while an upgraded WebSocket HMR connection and SSE client are open
    const bootBefore = (await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`)).json.bootId;
    wsSocket = await openRawWebSocket(gatewayPort, '/');
    fs.writeFileSync(tempServerFile, '// trigger gateway restart\n');

    await waitFor(async () => {
      const { status, json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return status === 200 && json.bootId && json.bootId !== bootBefore;
    }, { timeoutMs: 10000, label: 'gateway restart with active WebSocket' });

    // 7. Removing tempclient stops dynamic Vite servers and restores 404
    fs.rmSync(tempClientDir, { recursive: true, force: true });
    await waitFor(async () => {
      const { json } = await fetchJson(`http://127.0.0.1:${gatewayPort}/__noslop_dev_status`);
      return (
        !json.devSites?.['tempclient/vitedemo'] &&
        !json.devSites?.['tempclient/brokenvite'] &&
        !json.devSites?.['tempclient/depfail']
      );
    }, { timeoutMs: 10000, label: 'removed minisites pruned from dev status' });

    const goneRes = await fetchText(`http://127.0.0.1:${gatewayPort}/tempclient/vitedemo/`);
    assert.equal(goneRes.status, 404);
  } finally {
    sse?.close();
    wsSocket?.destroy();
    await stopProcess(devChild);
    await new Promise((resolve) => unrelatedServer.close(resolve));
    fs.rmSync(tempClientDir, { recursive: true, force: true });
    fs.rmSync(tempServerFile, { force: true });
  }
});
