import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverSites, parseHandoffMarkdown } from '../server/sites.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const MARKETING_DIR = path.join(ROOT_DIR, 'apps', 'marketing');
const SITES_DIR = path.join(ROOT_DIR, 'sites');

function findUngatedHoverRules(css) {
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\$\{[^}]*\}/g, '');
  const stack = [];
  const ungated = [];
  let token = '';

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === '{') {
      const prelude = token.trim().replace(/\s+/g, ' ');
      const insideHoverGate = stack.some(
        (entry) =>
          entry === '@media (hover: hover) and (pointer: fine)' ||
          entry === '@media (prefers-reduced-motion: reduce)',
      );
      if (!prelude.startsWith('@') && prelude.includes(':hover') && !insideHoverGate) {
        ungated.push(prelude);
      }
      stack.push(prelude);
      token = '';
    } else if (ch === '}') {
      stack.pop();
      token = '';
    } else if (ch === ';') {
      token = '';
    } else {
      token += ch;
    }
  }

  return ungated;
}

test('primary marketing app uses notslop.design branding and locks light-only mode', () => {
  const html = fs.readFileSync(path.join(MARKETING_DIR, 'index.html'), 'utf8');
  assert.match(html, /<title>notslop\.design<\/title>/);
  assert.match(html, /<meta\s+name="color-scheme"\s+content="only light"\s*\/?>/i);
  assert.match(html, /<meta\s+name="darkreader-lock"\s*\/?>/i);
  assert.doesNotMatch(html, /noslop/i);

  const css = fs.readFileSync(path.join(MARKETING_DIR, 'src', 'styles.css'), 'utf8');
  assert.match(css, /font-family:\s*'DM Sans';/);
  assert.match(css, /font-weight:\s*100 1000;/);
  assert.doesNotMatch(css, /newsreader|--serif/i);
  assert.match(css, /--rule:\s*#d4d4d0;/);
  assert.match(css, /:root\s*\{[^}]*color-scheme\s*:\s*only light\s*;/s);
  assert.match(css, /\bhtml\s*\{[^}]*color-scheme\s*:\s*only light\s*;/s);
  assert.match(css, /\bhtml\s*\{[^}]*background(?:-color)?\s*:/s);
  assert.match(css, /\bbody\s*\{[^}]*background(?:-color)?\s*:/s);
  assert.doesNotMatch(css, /\.shell\s*\{[^}]*background(?:-color)?\s*:/s);
  assert.deepEqual(findUngatedHoverRules(css), []);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*transform:\s*none;/);
  assert.doesNotMatch(css, /prefers-color-scheme\s*:\s*dark/i);

  const fontsDir = path.join(MARKETING_DIR, 'src', 'assets', 'fonts');
  assert.equal(fs.existsSync(path.join(fontsDir, 'dm-sans-latin-wght-normal.woff2')), true);
  assert.equal(fs.existsSync(path.join(fontsDir, 'dm-sans-LICENSE.txt')), true);
  assert.equal(fs.existsSync(path.join(fontsDir, 'newsreader-latin-standard-normal.woff2')), false);
  assert.equal(fs.existsSync(path.join(fontsDir, 'newsreader-LICENSE.txt')), false);

  const appJsx = fs.readFileSync(path.join(MARKETING_DIR, 'src', 'App.jsx'), 'utf8');
  assert.match(appJsx, /notslop\.design/);
  assert.match(appJsx, /Paul Shorey/);
  assert.match(appJsx, /https:\/\/paulshorey\.com/);
  assert.match(appJsx, /\/__notslop_events/);
  assert.match(appJsx, /site\.downloadUrl/);
  assert.match(appJsx, /Download \.zip/);
  assert.match(
    appJsx,
    /<a\s+className="study-title-link"\s+href=\{site\.urlPath\}\s+target="_blank"\s+rel="noopener noreferrer"\s*>/,
  );
  assert.match(
    appJsx,
    /<a\s+className="study-action"\s+href=\{site\.urlPath\}\s+target="_blank"\s+rel="noopener noreferrer"\s+aria-label=\{`View \$\{studyTitle\}`\}\s*>/,
  );
  assert.doesNotMatch(appJsx, /noslop/i);

  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'server', 'index.mjs'), 'utf8');
  assert.doesNotMatch(serverMjs, /Georgia|Iowan Old Style/i);
  assert.match(serverMjs, /box-sizing:\s*border-box;/);
  assert.match(serverMjs, /a:focus-visible\s*\{/);
  const styleBlocks = [...serverMjs.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  assert.equal(styleBlocks.length, 2);
  for (const block of styleBlocks) {
    assert.deepEqual(findUngatedHoverRules(block), []);
    assert.match(block, /#d4d4d0/);
  }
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
  assert.deepEqual(
    mmsClient.designs.map((design) => design.title),
    [
      'Mentor My Steps — Design 1 (Clean Editorial)',
      'Mentor My Steps — Design 2 (Crest Editorial)',
    ],
  );
  assert.deepEqual(
    mmsClient.designs.map((design) => design.downloadUrl),
    ['/mentormysteps/design1.zip', '/mentormysteps/design2.zip'],
  );
  assert.deepEqual(
    mmsClient.designs.map((design) => design.downloadFilename),
    ['mentormysteps-design1.zip', 'mentormysteps-design2.zip'],
  );
  assert.ok(mmsClient.handoff, 'mentormysteps client should include combined handoff recommendations');
  assert.equal(mmsClient.handoff.title, 'Launch Readiness & Client Handoff');
  assert.ok(mmsClient.handoff.intro.length >= 1);
  assert.equal(mmsClient.handoff.sections.length, 5);
  assert.equal(
    fs.existsSync(path.join(SITES_DIR, 'mentormysteps', 'design1', 'review', 'owner-brief.md')),
    false,
    'per-design owner-brief.md should be replaced by combined client handoff.md',
  );
});

test('parseHandoffMarkdown parses title, intro, headings, paragraphs, and nested lists', () => {
  const parsed = parseHandoffMarkdown([
    '# Client Launch Guide',
    '',
    'Opening paragraph.',
    '',
    '## Photos',
    '',
    'Replace placeholders.',
    '',
    '- **Hero:** Horizontal photo.',
    '  - Keep faces right-aligned.',
    '- **Releases:** Written consent.',
    '',
    '## Steps',
    '',
    '1. Verify phone.',
    '2. Wire payments.',
  ].join('\n'));

  assert.equal(parsed.title, 'Client Launch Guide');
  assert.deepEqual(parsed.intro, ['Opening paragraph.']);
  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.sections[0].heading, 'Photos');
  assert.equal(parsed.sections[0].blocks[1].type, 'list');
  assert.equal(parsed.sections[0].blocks[1].ordered, false);
  assert.deepEqual(parsed.sections[0].blocks[1].items[0].subitems, ['Keep faces right-aligned.']);
  assert.equal(parsed.sections[1].blocks[0].ordered, true);
  assert.equal(parsed.sections[1].blocks[0].items.length, 2);
});
