import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ERROR_TEXT, errText } from '../web/src/util.js';

// Every error code the Worker or the core can send must have plain-language text in the page (the replies carry the code only).
test('the page has text for every error code the Worker and the core can send', () => {
  const files = ['core/app.js', 'core/auth.js', 'core/jwt.js', 'core/util.js', ...readdirSync(new URL('../src', import.meta.url)).map(f => 'src/' + f)];
  const codes = new Set();
  for (const f of files) {
    const t = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    for (const m of t.matchAll(/(?:HttpError\(\d+,\s*|bad\(|forbidden\(|conflict\()'([a-z_]+)'/g)) codes.add(m[1]);
  }
  codes.add('internal'); codes.add('origin_not_allowed'); codes.add('network'); codes.add('server');
  assert.ok(codes.size >= 14, 'found ' + codes.size);
  const missing = [...codes].filter(c => !ERROR_TEXT[c]);
  assert.deepEqual(missing, []);
  for (const [c, text] of Object.entries(ERROR_TEXT)) { assert.ok(text.length > 15 && /[.]$/.test(text), c); assert.ok(!/[{}]|undefined/.test(text), c); }
  assert.equal(errText('something_new'), ERROR_TEXT.server, 'unknown codes fall back to the server message');
});
