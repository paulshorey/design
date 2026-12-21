import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MENTOR_DIR = path.resolve(__dirname, '..', 'sites', 'mentormysteps');
const DESIGNS = ['design1', 'design2'];

for (const design of DESIGNS) {
  test(`mentormysteps/${design} HTML pages lock color-scheme to light-only and disable Dark Reader`, () => {
    const dir = path.join(MENTOR_DIR, design);
    const htmlFiles = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.html'))
      .sort();

    assert.ok(htmlFiles.length > 0, `Expected HTML pages in mentormysteps/${design}`);

    for (const file of htmlFiles) {
      const html = fs.readFileSync(path.join(dir, file), 'utf8');
      const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
      assert.ok(headMatch, `${design}/${file} should contain a <head> block`);
      const head = headMatch[1];

      assert.match(
        head,
        /<meta\s+name="color-scheme"\s+content="only light"\s*\/?>/i,
        `${design}/${file} must declare <meta name="color-scheme" content="only light"> in <head>`,
      );
      assert.match(
        head,
        /<meta\s+name="darkreader-lock"\s*\/?>/i,
        `${design}/${file} must declare <meta name="darkreader-lock"> in <head>`,
      );
    }
  });

  test(`mentormysteps/${design} stylesheet enforces light-only color-scheme and explicit light root/body surfaces`, () => {
    const css = fs.readFileSync(path.join(MENTOR_DIR, design, 'styles.css'), 'utf8');

    assert.match(
      css,
      /:root\s*\{[^}]*color-scheme\s*:\s*only light\s*;/s,
      `${design}/styles.css must set color-scheme: only light on :root`,
    );
    assert.match(
      css,
      /\bhtml\s*\{[^}]*color-scheme\s*:\s*only light\s*;/s,
      `${design}/styles.css must set color-scheme: only light on html`,
    );
    assert.match(
      css,
      /\bhtml\s*\{[^}]*background(?:-color)?\s*:/s,
      `${design}/styles.css must set an explicit light background on html`,
    );
    assert.match(
      css,
      /\bbody\s*\{[^}]*background(?:-color)?\s*:/s,
      `${design}/styles.css must set an explicit light background on body`,
    );
    assert.doesNotMatch(
      css,
      /prefers-color-scheme\s*:\s*dark/i,
      `${design}/styles.css must not define dark-mode media overrides`,
    );
  });
}
