// Home-screen icon: the three head lines and the manifest.
//
// The shortcut has to open as an ORDINARY BROWSER TAB ("display": "browser"), because sign-in is Google's
// and a standalone web-app window changes how that behaves. And start_url and scope must be RELATIVE
// ("../", relative to the manifest in icons/), because the page is served from /LandFresh/ and not from the
// domain root: an absolute "/" would send the shortcut to YOUR-NAME.github.io and 404.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

test('the page head carries the three icon lines', () => {
  const t = read('../web/template.html');
  // Two theme-colors, so the browser chrome follows the app: indigo is painted nowhere in dark mode
  // (--accent becomes #8b9cff there), so a single fixed indigo left the chrome fighting the page.
  assert.match(t, /<meta name="theme-color" content="#f3f6fb" media="\(prefers-color-scheme: light\)">/, 'no light theme-color');
  assert.match(t, /<meta name="theme-color" content="#0e1424" media="\(prefers-color-scheme: dark\)">/, 'no dark theme-color');
  assert.match(t, /<link rel="apple-touch-icon" href="icons\/icon-180\.png">/, 'no apple-touch-icon');
  assert.match(t, /<link rel="manifest" href="icons\/manifest\.webmanifest">/, 'no manifest link');
  // relative, not rooted: the page lives under /LandFresh/, not at the domain root
  for (const m of t.match(/href="\/[^"]*"/g) || []) assert.fail(`absolute path in the head: ${m}`);
});

test('the manifest opens in a browser tab and uses relative paths', () => {
  const m = JSON.parse(read('../web/icons/manifest.webmanifest'));
  assert.equal(m.start_url, '../', 'start_url must be relative');
  assert.equal(m.scope, '../', 'scope must be relative');
  assert.equal(m.display, 'browser', 'a standalone window would change how Google sign-in behaves');
  assert.equal(m.theme_color, '#0e1424');
  assert.deepEqual(m.icons.map((i) => i.sizes), ['192x192', '512x512']);
  for (const i of m.icons) {
    assert.equal(i.purpose, 'any maskable', `${i.src} must survive a circular crop`);
    assert.ok(!i.src.startsWith('/') && !i.src.includes('://'), `${i.src} must be relative`);
  }
});

test('the icon files are the sizes they claim', () => {
  for (const [name, want] of [['icon-180.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
    const b = readFileSync(fileURLToPath(new URL('../web/icons/' + name, import.meta.url)));
    assert.equal(b.slice(1, 4).toString(), 'PNG', `${name} is not a PNG`);
    assert.equal(b.readUInt32BE(16), want, `${name} width`);
    assert.equal(b.readUInt32BE(20), want, `${name} height`);
    // no text metadata: no name, no email, nothing about who made it
    for (const bad of ['tEXt', 'iTXt', 'zTXt', 'eXIf']) {
      assert.ok(!b.includes(Buffer.from(bad)), `${name} carries ${bad} metadata`);
    }
  }
});
