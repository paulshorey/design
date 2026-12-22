import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverSites } from '../server/sites.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const MARKETING_DIR = path.join(ROOT_DIR, 'apps', 'marketing');
const SITES_DIR = path.join(ROOT_DIR, 'sites');

test('primary marketing app uses notslop.design branding and locks light-only mode', () => {
  const html = fs.readFileSync(path.join(MARKETING_DIR, 'index.html'), 'utf8');
  assert.match(html, /<title>notslop\.design<\/title>/);
  assert.match(html, /<meta\s+name="color-scheme"\s+content="only light"\s*\/?>/i);
  assert.match(html, /<meta\s+name="darkreader-lock"\s*\/?>/i);
  assert.doesNotMatch(html, /noslop/i);

  const css = fs.readFileSync(path.join(MARKETING_DIR, 'src', 'styles.css'), 'utf8');
  assert.match(css, /:root\s*\{[^}]*color-scheme\s*:\s*only light\s*;/s);
  assert.match(css, /\bhtml\s*\{[^}]*color-scheme\s*:\s*only light\s*;/s);
  assert.match(css, /\bhtml\s*\{[^}]*background(?:-color)?\s*:/s);
  assert.match(css, /\bbody\s*\{[^}]*background(?:-color)?\s*:/s);
  assert.doesNotMatch(css, /prefers-color-scheme\s*:\s*dark/i);

  const appJsx = fs.readFileSync(path.join(MARKETING_DIR, 'src', 'App.jsx'), 'utf8');
  assert.match(appJsx, /notslop\.design/);
  assert.match(appJsx, /Paul Shorey/);
  assert.match(appJsx, /https:\/\/paulshorey\.com/);
  assert.match(appJsx, /\/__notslop_events/);
  assert.doesNotMatch(appJsx, /noslop/i);
});

test('fake Northstar Labs client1 is removed and Mentor My Steps is discovered', () => {
  assert.equal(fs.existsSync(path.join(SITES_DIR, 'client1')), false);
  const catalog = discoverSites(SITES_DIR);
  assert.equal(
    catalog.clients.some((client) => client.slug === 'client1'),
    false,
  );
  const mmsClient = catalog.clients.find((client) => client.slug === 'mentormysteps');
  assert.ok(mmsClient, 'mentormysteps client should be discovered');
  assert.equal(mmsClient.name, 'Mentor My Steps');
  assert.deepEqual(
    mmsClient.designs.map((design) => design.design),
    ['design1', 'design2'],
  );
});
